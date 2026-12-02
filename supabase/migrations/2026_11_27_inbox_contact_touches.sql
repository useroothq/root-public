-- The Inbox's touches (Owes reply, and who answered a promise or a signal): every person's emails and meetings, one row each.
--
-- apps/api/src/lib/reachOut.mjs reads this to decide who to reach out to. Until this is applied it
-- reads the observations itself (touchesFromObservations) and gets the same numbers, only slower.
--
-- Per person (the observation's entity_id is the contact):
--   emails_in / emails_out   distinct messages (a copy in each mailbox counts once), bulk and
--                            automated mail left out (our reports and digests, no-reply senders)
--   meetings                 distinct days with a meeting held (calendar and recorder log the same call)
--   last_*                   the newest touch of each kind, never in the future
--   bookings                 inbound bookings (a calendar invitation, or a scheduling page's
--                            confirmation) since our last email or meeting with them
--   booking_name             the newest of those bookings' event name ("Discovery Call"), when it says
--   page_booked              ever booked on a scheduling page (Calendly, Cal.com)
--   peers                    { attendee email: days met together }, for the circle a person meets in
--
-- The booking patterns match reachOut.mjs (INVITE_SUBJECT, PAGE_BODY, EVENT_NAME). Re-runnable.
CREATE OR REPLACE FUNCTION public.inbox_contact_touches(p_workspace uuid, p_since timestamptz DEFAULT now() - interval '730 days')
RETURNS TABLE (
  contact_id uuid, emails_in integer, emails_out integer, meetings integer,
  last_at timestamptz, last_in_at timestamptz, last_out_at timestamptz, last_meeting_at timestamptz,
  bookings integer, booking_name text, page_booked boolean, peers jsonb
)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $$
  WITH t AS (
    SELECT o.entity_id, o.property, o.observed_at, o.raw,
           coalesce(o.raw->>'message_id', o.id::text) AS mid
    FROM observations o
    WHERE o.workspace_id = p_workspace
      AND o.entity_id IS NOT NULL
      AND o.property IN ('interaction.email_sent', 'interaction.email_received', 'interaction.meeting_held')
      AND o.observed_at >= p_since AND o.observed_at <= now()
      AND coalesce(o.raw->>'bulk', 'false') <> 'true'
      -- Automated mail is no touch (reachOut.mjs isAutomatedEmail): a no-reply or notification
      -- sender either way, and on our side a dated report subject or our product's sign-off.
      AND NOT (o.property <> 'interaction.meeting_held' AND (
        split_part(lower(btrim(coalesce(o.raw->>'from', ''))), '@', 1) ~ '^(no-?reply|do-?not-?reply|donotreply|notifications?|notify|newsletters?|news|mailer(-daemon)?|bounces?|digest|alerts?|updates|marketing|automated|system|calendar|invitations?)$'
        OR split_part(lower(btrim(coalesce(o.raw->>'from', ''))), '@', 2) ~ '(^|\.)(calendar|notifications?|notify|mailer|bounces?|no-?reply)(\.|$)'
        OR split_part(lower(btrim(coalesce(o.raw->>'from', ''))), '@', 2) ~ '(^|\.)luma-mail\.com$'
        OR (o.property = 'interaction.email_sent' AND (
          (position('·' in coalesce(o.raw->>'subject', '')) > 0
            AND (o.raw->>'subject') ~* '(january|february|march|april|may|june|july|august|september|october|november|december) [0-9]{1,2}, [0-9]{4}')
          OR btrim(coalesce(o.raw->>'body_text', '')) ~* '(^|\s)[-–—]\s*(opennous|northstar)\s*$'
          OR coalesce(o.raw->>'body_text', '') ~* '\m(sent|generated|delivered) (by|from|with|via) (opennous|northstar)\M'
        ))
      ))
  ),
  agg AS (
    SELECT entity_id,
      count(DISTINCT mid) FILTER (WHERE property = 'interaction.email_received')::int AS emails_in,
      count(DISTINCT mid) FILTER (WHERE property = 'interaction.email_sent')::int AS emails_out,
      count(DISTINCT (observed_at AT TIME ZONE 'UTC')::date) FILTER (WHERE property = 'interaction.meeting_held')::int AS meetings,
      max(observed_at) AS last_at,
      max(observed_at) FILTER (WHERE property = 'interaction.email_received') AS last_in_at,
      max(observed_at) FILTER (WHERE property = 'interaction.email_sent') AS last_out_at,
      max(observed_at) FILTER (WHERE property = 'interaction.meeting_held') AS last_meeting_at
    FROM t GROUP BY entity_id
  ),
  inbound AS (
    SELECT DISTINCT ON (t.entity_id, t.mid) t.entity_id, t.mid, t.observed_at,
      (t.raw->>'body_text') ~* 'powered by calendly|calendly\.com|cal\.com/|event name\M' AS page,
      ((t.raw->>'body_text') ~* 'powered by calendly|calendly\.com|cal\.com/|event name\M'
        OR btrim(t.raw->>'subject') ~* '^(updated )?invitation\M') AS booking,
      btrim((regexp_match(t.raw->>'body_text', 'event name\s+([^:]{1,60}?)\s+(?:location|date|time|invitee)\M', 'i'))[1]) AS name
    FROM t WHERE t.property = 'interaction.email_received'
    ORDER BY t.entity_id, t.mid, t.observed_at DESC
  ),
  book AS (
    SELECT i.entity_id,
      count(*) FILTER (WHERE i.booking AND i.observed_at > greatest(coalesce(a.last_out_at, '-infinity'), coalesce(a.last_meeting_at, '-infinity')))::int AS bookings,
      (array_agg(i.name ORDER BY i.observed_at DESC) FILTER (WHERE i.booking AND i.name IS NOT NULL
        AND i.observed_at > greatest(coalesce(a.last_out_at, '-infinity'), coalesce(a.last_meeting_at, '-infinity'))))[1] AS booking_name,
      coalesce(bool_or(i.page), false) AS page_booked
    FROM inbound i JOIN agg a ON a.entity_id = i.entity_id
    GROUP BY i.entity_id
  ),
  peer AS (
    SELECT x.entity_id, jsonb_object_agg(x.email, x.n) AS peers
    FROM (
      SELECT t.entity_id, lower(btrim(e.email)) AS email, count(DISTINCT (t.observed_at AT TIME ZONE 'UTC')::date)::int AS n
      FROM t CROSS JOIN LATERAL jsonb_array_elements_text(
        CASE WHEN jsonb_typeof(t.raw->'attendee_emails') = 'array' THEN t.raw->'attendee_emails' ELSE '[]'::jsonb END
      ) AS e(email)
      WHERE t.property = 'interaction.meeting_held' AND btrim(e.email) <> ''
      GROUP BY 1, 2
    ) x GROUP BY x.entity_id
  )
  SELECT a.entity_id AS contact_id, a.emails_in, a.emails_out, a.meetings, a.last_at, a.last_in_at, a.last_out_at, a.last_meeting_at,
         coalesce(b.bookings, 0) AS bookings, b.booking_name, coalesce(b.page_booked, false) AS page_booked, coalesce(p.peers, '{}'::jsonb) AS peers
  FROM agg a
  LEFT JOIN book b ON b.entity_id = a.entity_id
  LEFT JOIN peer p ON p.entity_id = a.entity_id;
$$;

REVOKE ALL ON FUNCTION public.inbox_contact_touches(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.inbox_contact_touches(uuid, timestamptz) TO service_role;

-- No new index: idx_observations_ws_property (workspace_id, property, observed_at DESC) already
-- makes this read an index range.

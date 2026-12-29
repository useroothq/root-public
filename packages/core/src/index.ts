export * from './types.js';
export * from './replySignals.js';
export * from './intentBand.js';
export * from './dateResolve.js';
export * from './db/client.js';
export * from './db/dashboards.mjs';
export * from './db/sqlAccess.js';
export * from './sql/validate.js';
export * from './db/entities.js';
export * from './db/entityOverlay.js';
export * from './db/pipelineStage.js';
export * from './db/observations.js';
export * from './db/workspaceStages.js';
export * from './db/workspacePipelines.js';
export * from './db/supportAccess.js';
export * from './db/crmWriteState.js';
export * from './db/crmPipelineRef.js';
export * from './db/companyFamily.js';
export * from './db/claims.js';
export * from './db/teamMembers.js';
export * from './db/workspaceDomains.js';
export * from './db/relationship.js';
export * from './db/personalFacts.js';
export * from './db/personalReread.js';
export * from './db/relationshipOwner.js';
export * from './policy/index.js';
export * from './db/predictions.js';
export * from './db/externalScores.js';
export * from './db/notes.js';
export * from './db/marketEntities.js';
export * from './db/claimLinks.js';
export * from './db/voiceProvenance.js';
export * from './db/intelTimeline.js';
export * from './db/readLedger.js';
export * from './db/intelTopics.js';
export * from './db/recordBriefs.js';
export * from './db/documents.js';
export * from './db/brains.js';
export * from './db/meetingSummaries.js';
export * from './db/meetingTasks.js';
export * from './db/meetingTaskClosure.js';
export * from './db/insightSynthesis.js';
export * from './db/playbookProposals.js';
export * from './db/claimCategories.js';
export * from './db/claimTime.js';
export * from './db/insightCategories.js';
export * from './db/insights.js';
export * from './db/insightBoard.js';
export * from './db/aboutUsClaims.js';
// What the workspace has learned, for the next action (GET-1042); the Cloud layer registers the source.
export { registerIntelligenceSource, intelligenceFor, intelligenceRefs } from './intelligenceContext.mjs';
// The Intelligence files (GET-1042), open source since 2026-10-29. Importing this registers the source.
export { recordSkillOpen, openStats, skillOverview, oneLine, isOwnSkill, saveOwnSkill, skillCounts, audienceOf, assignedTo, rolesOf, logChange, listAssignments, assignmentsFor, saveAssignment, removeAssignment, listChanges, rollbackChange, deskFor, deskLibrary, skillHistory, reachOf, workspacePeople } from './context/assignments.mjs';
export { readIntelligence, sectionsOf, pickSections, wordsOf, renderSection } from './context/intelligence.mjs';
export { intelligenceRule, withoutIntelligenceRefs } from './intelligencePrompt.mjs';
// Settings > Knowledge, the workspace context library (GET-875); open source since 2026-10-29.
// RevBox tags (registerContextBoxes) are retired with RevBoxes (GET-1763): nothing registers them.
export {
  CONTEXT_KINDS, MARKED_KINDS, CONTEXT_VISIBILITY, missingLibrary, contextFileVisible, contextFileEditable, validateContextFile,
  registerContextBoxes, contextFileOut, listContextLibrary, loadContextFile, createContextFile, updateContextFile, deleteContextFile,
  recordContextVersion, listContextVersions, restoreContextVersion, workspaceIcpContext, workspaceAboutContext,
  ICP_LEARNED_START, ICP_LEARNED_END, withoutLearnedBlock, learnedBlockOf, withLearnedBlock, scorecardSeedText,
  readableContextFiles, pushDocument, pushOwnPage, sharedWith, accessLabel, contextFileReaders, addToDocument, withUpdate, withUpdatesKept, UPDATES_HEADING,
} from './context/library.mjs';
// Kept-current documents (GET-1176): a pushed document a workflow rewrites on every event it listens to.
export {
  KEEP_CURRENT_EVENTS, normalizeBrief, sectionsOfBody, rankSections, totalCount, keepCurrentPrompt, parseRewrite, rewriteRefusal,
  rewriteDocument, keptCurrentStep, eventWriteUp, writeUpPrompt,
} from './context/keptCurrent.mjs';
export * from './db/flags.js';
export * from './db/canonicalAxes.js';
export * from './db/conflicts.js';
export * from './db/identityProposals.js';
export * from './db/search.js';
export * from './db/hybridSearch.js';      // GET-1056
export * from './db/temporalWindow.js';    // GET-1056
export * from './context.js';
export * from './query.js';
export * from './attention.js';
export * from './pipeline.js';
export * from './embed.js';
export * from './evidence.js';
export * from './counterEvidence.js';
export * from './provenance.js';
export * from './evidenceDetail.js';
export * from './explainIdentity.js';
export * from './db/contacts.js';
export * from './db/scorecard.js';
export * from './db/workerRuns.js';
export * from './db/syncedTables.js';
export * from './db/activities.js';
export * from './db/observationDeals.js';
export * from './db/pipelineStageStats.js';
export * from './db/pipelineWeek.js';
export * from './services/crmAgent.js';
export * from './services/followUps.js';
export * from './db/triggers.js';
export * from './db/webhookDeliveries.js';
export * from './db/managedWebhooks.js';
export * from './db/githubDispatch.js';
export * from './db/coachingRubric.js';
export * from './db/callScorecards.js';
export * from './services/callScoring.js';
export * from './services/callPage.js';
export * from './services/settleClaimQueue.js';
export * from './services/accountHealth.js';
export * from './services/accountHealthState.js';
export * from './services/dealCloseRecord.js';
export * from './services/backfillLock.js';
export * from './services/callReviewStore.js';
export * from './db/workspaces.js';
// Note: db/memories.ts removed in Phase 1 — superseded by db/notes.ts (claim-shaped).
export * from './utils/identity.js';
export * from './utils/photoUrl.js';
export * from './utils/email.js';
// Passages of a conversation and search over them (GET-1272).
export { passagesOf, fusePassages, writeConversationPassages, searchConversationPassages, PASSAGE_TARGET, PASSAGE_MAX, recencyWeight, querySpellings, RECENCY_HALF_LIFE_DAYS } from './services/passageSearch.mjs';
// What an agent reads of conversations (GET-1271): cards, then one source's words, behind the Permissions settings.
export { listConversations, readConversationSource, trackedCompetitors, passagesAround, cardInBook, shapeCard, cardClass, matchesRelationship, hiddenFromViewer, conversationMeta, RELATIONSHIP_VALUES, CONVERSATIONS_MAX, SOURCE_PAGE } from './services/conversations.mjs';
// The conversation card (GET-1270): one record per conversation, with our summary and tags.
export { PROMOTE_AT, normalizeTag, facetsOf, topicsOf, mentionsOf, cardSummary, resolveTopic, cardFromRun, writeConversationCard, saveConversationCard, markConversationFailed, kindOfTool } from './services/conversationCard.mjs';
export { THREAD_SETTLE_MS, THREAD_CARD_MAX_CHARS, threadCardPrompt, parseThreadCard, threadFacets, threadCardFrom, emailThreadText, slackThreadText, slackCardBase, threadText, writeThreadCard, readSettledThreadCards } from './services/threadCards.mjs';
export { emailThreadRef, threadSubject, callTitle, emailThreadCard, filedCallCard, threadGrew, transcriptOf, fileConversationCards, filedSince, fileRecentConversationCards } from './services/filedCards.mjs';
export { markMeetingUnread, READABLE_MEETING_SOURCES, filedMeetingId, filedMeetingRef, readRefsFrom, unreadFiledMeetings, loadFiledMeetingRows, loadReadMeetingRefs, stampMeetingRead, READ_DONE, readDoneId, cutShortMeetings, CUT_SHORT_SINCE } from './services/filedMeetings.mjs';
export { machineSenderReason, isRoleInbox, MIN_THREAD_CHARS, normalizeSubject, threadKeyOf, sideOf, groupIntoThreads, selectEmailThreads, lastAt } from './services/emailThreadRules.mjs';
export * from './utils/linkedin.js';
export * from './utils/encryption.js';
export * from './utils/googleAuth.js';
export * from './services/crmPush.js';
export * from './services/crmWriteback.js';
export * from './services/hubspotAutomation.js';
export { AI_FIELD_DEFAULTS, buildFieldsPrompt, parseFieldsAnswer } from './services/crmFieldsFromConversation.mjs';
export { checkEmail, checkPhone } from './services/contactFields.mjs';
export { EMAIL_DRAFT_SYSTEM, DEFAULT_SUBJECT, parseEmailDraft } from './services/emailDraftBrief.mjs';
export * from './services/outcomes.js';
export * from './services/icpScorer.js';
// The learned ICP scorer's code (open source since 2026-10-29): the scorer, the nightly backtest that
// checks it against closed deals, and the win-model fit. Staking and re-scoring are reached through
// services/icpScorer.ts above, which Cloud turns on; their names are not exported twice here.
export * from './icp/scorecard.js';
export { writeLayerClaims, hasScoreableFeature, entitiesNeedingScore } from './icp/predictions.js';
export * from './icp/icpBacktest.js';
export * from './icp/winModelFit.js';
export * from './services/pipelineFeatures.js';
export * from './services/funnelTimeline.js';
export * from './services/dealRollup.js';
export * from './services/forecast.js';
export * from './services/forecastRun.js';
export * from './services/winModel.js';
export * from './services/crmHygiene.js';
export * from './services/crmProvenance.js';
export * from './services/crmReconcile.js';
export * from './services/crmApply.js';
export * from './services/actionItems.js';
export {
  TASK_STATUSES, MAX_LINEAR_ISSUES, MAX_PROGRESS_NOTE_CHARS,
  parseTaskId, taskIdOf, statusValue, planBulk, readTaskClaims, applyBulkStatus,
  parseLinearIssueKey, normalizeLinearIssues, normalizeProgressNote,
  linearIssuesOf, progressNoteOf, planTaskProgress, progressValue, applyTaskProgress,
} from './services/taskStatus.mjs';
export * from './services/mentions.js';
export * from './services/committee.js';
export * from './services/meetingPolicy.js';
export * from './services/promiseRecurrence.js';
export * from './services/titleRead.js';
export * from './services/adoptCrmOwnership.js';
export * from './services/canonicalProjection.js';
export * from './integrations/crm/index.js';
export * from './integrations/crm/portal.js';
export * from './integrations/posthog.js';
export { accountUsageSignals, seatDroppedSignal } from './services/usageSignals.mjs';
// The data audit, shared by the API route (`root audit`) and the nightly worker sweep.
export { runAudit } from './audit.mjs';
// Who owes whom a reply, from the order of touches (GET-255).
export { replyOwedFromTouches, loadReplyOwed, touchDirection, REPLY_TOUCH_PROPERTIES } from './services/replyOwed.mjs';
// HTML → text for message bodies and previews (GET-249). One stripper instead of four.
export { htmlToText, messageBodyText, splitMessage, dropQuotedText, decodeEntities, looksLikeHtml } from './text/htmlToText.mjs';
// One pronoun guard for both writers — the worker's persistFacts and the API's record (GET-368).
export { violatesPronounRule, PRONOUN_RULE_REASON } from './text/pronounGuard.js';
export { isTitleOnlyFact, TITLE_ONLY_REASON } from './text/titleOnlyGuard.js';
export { isAutoNotification, AUTO_NOTIFICATION_REASON } from './text/autoNotification.js';
export { notACommitment } from './text/notACommitment.js';
// Who may post to an inbound webhook (GET-1088).
export { TOKENED_PROVIDERS, inboundToken, inboundTokenValid } from './webhooks/inboundToken.mjs';
// Message privacy by participant (GET-244): who may read an email's or LinkedIn message's content.
export {
  PRIVATE_MESSAGE_TYPES, isPrivateMessageType, messageParticipants, canReadMessage, messageDirection,
  redactedMessageLabel, redactObservationForViewer, redactActivityForViewer,
  applyMessagePrivacyToActivities, loadMessageViewer, messageViewerForContext,
  redactObservationRowsForViewer, canReadMeetingRaw, contentOpenOn, forgetMessageViewers, MESSAGE_CONTENT_VALUES,
  // What was derived from a message follows the message (GET-253).
  TEAM_VIEWER, derivedSources, loadDerivedSources, loadConversationCards, canReadDerived, isDerivedProperty,
  filterDerivedForViewer, derivedViewerForContext, filterByCitedClaimsForViewer, derivedAudienceKey, redactDerivedText,
  // Words cited by ref, from a call or a message, follow it (GET-1269).
  MEETING_TOOLS, isMeetingRef, meetingRowRef, readableSourceRefs, redactQuotesByRef, redactMeetingRowsForViewer,
  // Share meetings (GET-1390).
  sharedBusinessMeeting, loadSharedMeetingOwners,
} from './privacy/messagePrivacy.mjs';
// Who memory belongs to, and the quote rule (2026-11-17).
export * as memoryVisibility from './privacy/memoryVisibility.mjs';
export { meetingPlace } from './utils/meetingPlace.mjs';
// Who a call is with decides what is read from it (GET-1147).
export {
  DEFAULT_EXTRACTION_GROUPS, FALLBACK_GROUP, CONFIDENCE_FLOOR, mergeGroups, loadExtractionGroups, normalizeCustomGroup,
  normalizeItems, normalizeCategories, buildRelationshipPrompt, parseRelationship, sampleCall, allowedCategories, readsFacts,
  groupCriteria, factsForGroup, TEAM_GROUP, roomPlan, roomCriteria, factsForPeople, isSalesGroup, relationshipFromVerdicts, loadRelationship, relationshipNotes, sellsTo, isSellingCall, teamSideFacts, renderContextPack, quoteIn, speaksForCheck,
  // A person's relationship, set by hand (GET-1157).
  callGroupOf, loadSetRelationships, applySetRelationships, isThinReason, isNotRead, canRereadCall, claimsOffGroup, retireOffGroupClaims,
} from './extraction/relationshipGroups.mjs';
// Setting a person's relationship, and claiming a record as ours (GET-1157, GET-1159, GET-1166).
export { applyPersonRelationship, confirmOwnRecord } from './extraction/personRelationshipSet.mjs';
// Who a person is to us, judged once per person before extraction (GET-1159).
export {
  FREEMAIL, PHRASES, domainClass, buildPersonEvidence, priorFromEvidence, condenseEvidence, buildPersonJudgmentPrompt,
  parsePersonJudgment, judgePerson, askPriority, worthAsking, domainRulesFrom, examplesFrom,
} from './extraction/personJudgment.mjs';
export {
  intelItems, intelSectionsKey, buildIntelSectionsPrompt, parseIntelSections, loadIntelSections, saveIntelSections, LEFTOVER_TITLE,
} from './extraction/intelSections.mjs';
export { locateQuote, speakerOf } from './extraction/quoteContext.mjs';
// The one model door (GET-242): every single-turn model call in the API and the worker goes
// through createMessage. Plain JS, carried into dist by allowJs.
// The automation engine. Both apps run it — the worker on a cron, the API for a test run —
// so it lives here rather than in either of them (GET-426).
export {
  runAutomationDailyPoll, runAutomationsForWorkspace, makeArtifactForTest,
  emitDealEventsPoll, emitStalledDealsPoll, emitIcpEventsPoll, emitPeopleAddedPoll, icpChanges, previewAutomationVars, composeAutomationEmail, automationEmailPreview, automationContextPreview, searchAutomationAccounts, CONTEXT_PARTS,
  processAccountSignals, detectNextStepSignalsPoll, listAccountSignals, SIGNAL_LABEL, SIGNAL_KINDS, runCallEndedAutomations, CALL_TRANSCRIPT_CHARS, registerStepHandler, rulesPass, rulePasses, decideAutomationRun, listAutomationApprovals, getAutomationRun, documentOutput, describeDone, reasonWords, startTestRun, latestTestTrigger, sendRunEmail, runScheduledFlow, flowRunsSteps, scheduledRead, ownerMaySee, agentColumnsOf, JOB_PROMPTS, processHubspotFieldChanges, runFieldChangeAutomation, processPostHogEvents, runPostHogEventAutomation, saveApprovalChoices, testTriggers,
  // What an extension's steps reach (GET-910).
  stepHandler,
  keepDocumentCurrent,
  buildContextPack,
} from './services/automationRun.mjs';
// A workflow's AI steps on the customer's own Claude or Codex (GET-1374).
export {
  workflowAiSource, runnerAgents, aiSourceOf, AI_SOURCES, OWN_CALL_TIMEOUT_MS, ownCallStatus, dropWorkflowCall, runnerRequest, CONTEXT_PACK_CHARS, CONTEXT_PACK_KEYS, contextPackSpec, fitContextPack, RUNNER_HOW,
} from './services/workflowOwnPlan.mjs';
// The models a Play's AI step runs on, per who pays (GET-1517).
export {
  PLAY_MODEL_SOURCES, PLAY_MODELS, PLAY_EFFORTS, modelsFor, defaultModelFor, playSourceOf, isPlayModel, resolvePlayModel, runnerModelsFor, playModelLabel, playModelMenu, MODEL_DATA_STEPS, callsModel, dataStepModel,
} from './services/playModels.mjs';
// Workflows on the workspace's own records (GET-1212, GET-1213, GET-1214): record triggers, the
// webhook intake's runner, and the Wait pick-up.
export {
  RECORD_TRIGGERS, MAX_RECORD_CHAIN, recordEventMatches, recordTriggerAllowed, loadRecord, recordTriggerLabel, runRecordWorkflow,
  fireRecordEvent, recordTestTrigger, startRecordTestRun, resumeWaitingRuns, recordVars, payloadVars, valueAtPath, waitMs, waitWords, recordContextText, fmtValue, MAX_WAIT_MS,
} from './services/recordWorkflows.mjs';
export { saveRowsTable, parseRows, rowFields, rowName, rowValues, rowIdentity, dedupeRows, ensureRowsTable, runSaveRowsStep, upsertPlan, upsertKeyOf, tableIndex } from './services/saveRows.mjs';
// The team's CRM setup (GET-1381): pipelines that count, won/lost stages, reason and competitor properties.
export { getCrmProfile, confirmCrmProfile, profileText, detectCrmProfile, cleanProfileEdit, PROFILE_PROPERTY_KINDS } from './services/crmProfile.mjs';
export { refreshCrmProfile } from './services/crmProfileRead.mjs';
// The learned ICP model (GET-1414): signals with lift from resolved ICP-fit predictions; the API renders it, the brain loop reads it.
export { computeIcpModel, summarizeScoreQuality } from './services/icpModel.mjs';
// The GTM Brain (GET-1400): market, personas, pillars, objections, competitors, signals, keywords, voice.
export * as gtmBrain from './brain/index.mjs';
// Objections from memory (GET-1383): the live dashboard, the brief's likely objections, the playbook page.
export { objectionsBoard, groupObjections, boardTotals, boardText, objectionPeriod, objectionFact, likelyObjections, likelyObjectionsFrom,
  likelyObjectionsText, answerFromPage, objectionPlaybookPage, objectionPlaybookOrLegacy, objectionAnswers, ensureObjectionPlaybookPage, legacyPlaybookSections, retiredContextFileIds, LEGACY_OBJECTIONS_KEY, OBJECTION_PAGE_KEY, OBJECTION_PAGE_TITLE, LIKELY_OBJECTIONS_RULE,
  loadBuyerObjections, buyerObjectionPointIds, buyerVerdict, isBuyerObjection, BUYER_RELATIONSHIPS } from './services/objections.mjs';
// Why a deal was lost, one reason per deal (GET-1837), and complaints counted by distinct customer.
export { primaryLossReason, summarizePrimaryReasons, evidenceOf, reasonOfClaim, isOurSide, repReasonKey, competitorIn, competitorFileFor, primaryReasonFact, PRIMARY_REASON_PROPERTY, LOSS_REASONS, NEAR_CLOSE_DAYS } from './services/lossReason.mjs';
// The reason the buyer gave, read from the last conversations before a lost deal closed (GET-1847).
// Where the CRM and the evidence disagree, per deal (GET-1854).
export { buildCrmDiffers, crmDiffersLines, describeSource, sourceType, periodOf, moneyIn, CRM_DIFFER_FIELDS } from './services/crmDiffers.mjs';
export { lossDealsFor, lossReadLines, buildLossReasonPrompt, checkLossReason, readLossReason, lossReasonFact, fileLossReasons, statedReasonFromClaim, lossReasonProperty, LOSS_REASON_STATED_PREFIX, LOSS_READ_DAYS, LOST_OUTCOMES, STATED_KINDS as LOSS_STATED_KINDS } from './engineV2/lossReason.mjs';
// Closing this month judged from the evidence, the CRM close date only an input (GET-1853).
export { judgeLikelyThisMonth, waitingStepsIn, waitingPhrase, monthOf as thisMonthOf, LIKELY_THIS_MONTH_DEFINITION, WAITING_ON_DEFINITION, VERDICTS as THIS_MONTH_VERDICTS } from './services/likelyThisMonth.mjs';
export { judgeFacts, judgeFactsHash, majorityVerdict, JUDGE_VOTES, buildLossJudgePrompt, checkLossJudge, judgeLoss, lossJudgeFact, lossJudgeCurrent, LOSS_JUDGE_VERSION, LOSS_JUDGE_PROPERTY, JUDGE_LOOKBACK_DAYS, JUDGE_MAX_FACTS } from './engineV2/lossJudge.mjs';
export { complaintsBoard, groupComplaints, complaintPeriod, COMPLAINT_TAGS } from './services/complaints.mjs';
// Operational call_ended scope/topic routing & Linear connector routing (GET-1942).
export {
  CALL_SCOPES, CALL_TOPICS, LINEAR_MODES, classifyCallScope, classifyCallTopic,
  matchesCallTrigger, shouldEnableLinear, POST_MEETING_BRIEF_TEMPLATE,
} from './services/callRouting.mjs';
// Interpreted events (GET-950): the rules behind account.champion_left, account.expansion_requested
// and deal.stalled. The stale-deal rule is shared with the API's stale-deal automation.
export { championLeftEvent, championWhoLeft, replacementFor, championLeftConfidence, expansionRequestedEvent, stalledDealEvent, quietOpenDeals, staleDealFiring, REPLACEMENT_WINDOW_DAYS } from './services/interpretedEvents.mjs';
// Slack layouts for automation output (GET-858): the formats, the AI's JSON shape, parse and text.
export { SLACK_FORMATS, slackFormatOf, structuredSlackFormat, slackFormatInstruction, parseSlackContent, normalizeSlackContent, slackContentText, extractJsonObject } from './services/slackFormats.mjs';
// Record events (GET-559): every detector emits through one door; the trigger worker delivers.
export { emitEvent, buildEventRecord, eventEnvelope, EVENT_API_VERSION } from './services/events.mjs';
// The event log (GET-939): every event once, for the Events page and GET /v2/events.
export { listEvents, getLoggedEvent, EVENT_LOG_RETENTION_DAYS, EVENTS_PAGE_MAX } from './db/eventLog.mjs';
// HubSpot fields as automation variables (GET-567): listed from the stored schema, read live.
export { hubspotFieldList, hubspotTemplateVars, hubspotPropsIn } from './services/hubspotVars.mjs';
export {
  createMessage, withOwnModel, ownModelActive, ownModelOwner, registerWorkspaceRouter, withWorkspace, currentWorkspace, OWN_BACKFILL_OPEN, messageText, parseJsonArray, ModelUnavailableError, registerAnthropicClient, registerUsageSink, registerRunSink,
  ingestionModel, ingestionFallbackModel, fallbackModel,
  pipelineModel, pipelineFallbackModel, writingModel, writingFallbackModel, brainModel, brainFallbackModel, tierModels, insightBoardModel,
  modelEndpoint, modelRoute, modelSetupStatus,
} from './llm/modelDoor.mjs';
// All of a workspace's AI on its Codex subscription (GET-1740).
export { codexRouter, aiRunsOnOf, instanceAiRunsOn, AI_RUNS_ON, RunnerUnavailableError } from './llm/runnerRoute.mjs';
// Every model run, for Settings → Inference → Logs, and how reading stands (GET-1752).
export { recordModelRun, listModelRuns, readingQueueCounts, runPurpose, liveRun, finishedRun, MODEL_RUNS_KEEP_DAYS, STUCK_WAITING_MS } from './db/modelRuns.mjs';
// A run that files history with no model calls, and when a trial's pulls stop (GET-1087).
export {
  isNoCardTrial, trialHasLapsed, onFreePlan, CANCELED_GRACE_DAYS, DELETE_AFTER_BLOCK_DAYS, cancelGraceEnds, inCancelGrace,
  accessBlocked, blockedReason, blockedSince, dataDeletionAt, dataDeletionDue,
} from './services/trialGate.mjs';
export { dropStoppedRoutines } from './services/routineGate.mjs';
export { withSyncOnly, syncOnlyStore, isSyncOnly, SyncOnlyModelCall } from './llm/syncOnly.mjs';
// Who pays for reading: our credits, or each person's own plan through their runner (GET-1289).
export { READING_MODES, RUNNER_ONLINE_MS, readingOf, hostedReadAllowed, runnerOnline, loadReading } from './llm/readingMode.mjs';
// What a model call cost, from one price table for both apps and the door (GET-957).
export { PRICING as MODEL_PRICING, priceFor, computeCost, usageRow, usageRowsFor } from './llm/usageCost.mjs';
// Model provider failures sorted for people and ops, and where Claude calls go (GET-885).
export { classifyProviderError, providerErrorSummary } from './llm/providerError.mjs';
// Slack trouble named and alerted once (GET-901) is Cloud's, with Slack: '@useroothq/core/features' (GET-910).
export { OPENROUTER_MESSAGES_BASE, openRouterClaudeId, claudeIdFromOpenRouter, claudeProvider, claudeClientOptions, routeClaudeClient } from './llm/claudeRoute.mjs';
// Deal health — the contextual account score + its signals, shared by the API (account page,
// /v2/deals) and the worker (nightly refresh). Plain JS, carried into dist by allowJs.
export { computeDealHealth, loadHealthInputs, loadHealthHistory, loadAccountHealth, loadNextSteps } from './services/dealHealth.mjs';
// One deal's health from its slice of the account: the deal page and the job that stores a score
// on every open deal row read the same slice, so the board and the page never disagree.
export { sliceDealHealth, claimFiledToDeal, loadDealHealthAccount, loadHealthActivity, lastBuyerResponseAt, dealHealthReason, dealHealthForAccount } from './services/dealHealthSlice.mjs';
// The semantic layer (GET-1660): one definition per number. Reports count through these, never their own copy.
export { useStageVocabulary, METRICS, METRIC_SETTINGS_DEFAULTS, METRICS_BRAIN_PATH, metricSettings, metricSettingsFromText, loadMetricSettings, hasBrainFile, loadDealCloseDateObservations, loadOpenedDealOutcomes, loadEntityCountryMap, loadDealCurrencyMap, metricsBrainTemplate,
  pipelineCoverage, COVERAGE_MIN_CLOSED_DEALS, learnCoverage, pastPeriods, stageConversion, pipelineCreated, STAGE_CONVERSION_MIN_DEALS, LEARN_MIN_PERIODS, LEARN_MAX_MONTHS, TARGETS_BRAIN_PATH, targetsFromText, targetFor, periodBounds, resolveTargetPeriod, loadTargets, targetsBrainTemplate, parseAmount,
  CAPACITY_BRAIN_PATH, CAPACITY_STALE_DAYS, capacityFromText, loadCapacity, capacityBrainTemplate, salesCapacity,
  describeMetric, definitionsFor, metricCatalog, winRate, winRateDecided, createdToWon, wonRevenueShare, customerRetention, winRateOf, outcomeCounts, avgDealSize, pipelineValue, daysToClose, dealDaysOpen, pct1, commitSplit, closeDateMoves, CLOSE_DATE_SLIPPED_MIN_MOVES, monthsBefore, MONTHS_WINDOW_DEFINITION, daysQuiet, isQuietDeal, quietDeals, QUIET_DEAL_DEFINITION } from './metrics/index.mjs';
// RevOps method nodes (GET-1922): small, single-concept knowledge files in the repo, linked to metrics and audit checks.
export { NODE_SECTIONS, SOURCE_TAGS, defaultNodesDir, parseNodeMarkdown, validateNode, loadKnowledgeNodes, listDomainNodes, getKnowledgeNode } from './knowledge/nodes.mjs';
import { useStageVocabulary as registerStages } from './metrics/index.mjs';
import { PIPELINE_LADDER as STAGE_LADDER, TERMINAL_STAGES as STAGE_TERMINALS } from './pipeline.js';
registerStages(STAGE_LADDER, STAGE_TERMINALS);
export { isEngagementEvent, engagementTrend, medianBuyerResponseDays, multiThread, windowedCounts, ENGAGEMENT_DEFS,
  EVIDENCE_SNAPSHOT_TYPES, isEvidenceSnapshot, activityOutbound, isInboundActivity, isOutboundActivity, isDirectParticipation, isBuyerResponse } from './services/engagement.mjs';
export { DECISION_ROLES, isTwoWay, decisionMakers, committeeRating, computeAccountHealth, selectNextStep,
  isTwoWayTouch, twoWayTouches, engagementWindows, GRADE_METER, gradeMeter, loadEngagementActivity } from './services/accountHealthScore.mjs';
export { claimValidAt, accountHealthAsOf, backfillAccountHealth, buildHealthSeries, snapshotPoint, snapshotObservation, hasHistory, recordAccountHealthSnapshot, loadAccountHealthSnapshots, loadAccountHealthTrend, loadAccountCalls, loadCustomerForHealth } from './services/accountHealthHistory.mjs';
// The decision loop, shared the same way: the API writes proposals and verdicts, the worker
// confirms them off ingested sends. Neither app can import from the other's dir, and this
// logic has to be identical on both sides — a second copy of the body-hash normalization is
// exactly how the accept-vs-edit label would rot.
export {
  proposeDecision, recordVerdict, confirmDecision, confirmByAction, listDecisions, summarizeDecisions,
  mirrorDraftAsDecision,
  editMetrics, hashBody, VERDICTS, STATUSES,
} from './db/decisions.mjs';
// A thumb on a lead a Play found (GET-1514): a ruling on our own proposal, not a fact about the
// buyer, so it is a decision rather than an observation.
export {
  recordLeadVerdict, leadFeedbackStats, leadDecisionId, LEAD_FEEDBACK,
  leadVerdictsFor, clearLeadVerdict, playLeadStats, learnNow,
} from './db/leadFeedback.mjs';
// Learned instructions — the read that turns what the loop knows into guidance the agent
// receives as context rather than as a report it has to interpret.
export {
  learnedInstructions, renderInstructions, instructionsVersion,
  INSTRUCTION_MIN_N, MAX_RULES,
} from './db/instructions.mjs';
// Constraints — the things this operator does not do. A filter where we generate, the
// hardest-worded block we have where we cannot.
export {
  addConstraint, listConstraints, removeConstraint, bindingConstraints,
  renderConstraints, applies as constraintApplies,
} from './db/constraints.mjs';
// Stated preferences — what someone said, or what one correction made obvious. The sibling of
// ri_observations: those are mined and need n, these were told to us and need none.
export {
  addPreference, listPreferences, renderPreferences,
} from './db/preferences.mjs';
// Rules — what a rep said their deals must do (GET-846). Guidance reaches the agent; a checked
// rule is evaluated in the background against the check catalogue.
export {
  buildRuleRow, addRule, listRules, updateRule, removeRule, renderRules,
} from './db/rules.mjs';
export * from './services/ruleChecks.js';
// Deal scoring — P(win), timing and the deal outlook. The revenue forecast that rolls it up
// for a period is Root Cloud's, in '@useroothq/core/features' (GET-843).
export * from './services/funnelTimeline.js';
export * from './services/winModel.js';
export * from './services/forecast.js';
export * from './services/forecastRun.js';

// Task ownership, resolved late — a commitment names an address, and the seat is bound whenever
// one exists for it. The people who make commitments are usually not users yet (GET-383).
export { seatsByEmail, ownerOfTask, normaliseOwnerEmail } from './services/taskAssignee.js';
export {
  emptyTaskProvenance, provenanceFromModel, matchPersonByName, dealForTask, pickOnlyOpenDeal, companyOfContact,
  type TaskProvenanceFields, type DealLink, type NamedPerson,
} from './services/taskProvenance.js';
export { previousMeetingTasks, carriedOver, retirePreviousMeetingTasks, retireMeetingNotes, meetingTaskKeyRange, meetingTaskKeyPattern, type PreviousTask } from './services/meetingReread.js';

// Task closure. It used to live in apps/api and run ONLY as a side effect of opening the Tasks
// page — so a workspace nobody opened never closed a task. One customer sat with nearly every task still open (GET-384).
// Shared here so the page and the scheduled sweep run one implementation, not two.
export { autoCloseActionItems, personNamedIn, promisedAtOf } from './services/actionItemClosure.mjs';
export { closeTasksBySentEmail, emailCandidatesFor, settleVerdict, parseEmailVerdict, buildEmailJudgePrompt, emailReason, taskEvidenceForViewer, isSelfFiled, nameLike, namesPerson } from './services/taskEmailClosure.mjs';
export { hubspotObjects, hubspotObjectFields, readHubspotRecords, summarizeRecords, periodsFor } from './services/hubspotRead.mjs';
export { hubspotFieldChanges, changesFromHistory, changeText } from './services/hubspotFieldTrigger.mjs';

// The engine's extension seam (GET-910). '@useroothq/core/features' registers the one left: retired
// RevBox jobs never run (GET-1763).
// The built-in drafters' email voice block (GET-902); the voice files are read in '@useroothq/core/features'.
export { emailVoiceBlock } from './services/emailVoiceBlock.mjs';
// The Accounts table's per-account overview (GET-894): deal count and latest signal.
export { accountOverview, personalAccountIds, requireWorkspaceMember, registerAccountOverviewFallback } from './db/accountOverview.mjs';
export { registerAutomationExtension, loadAutomationExtension, automationExtension } from './services/automationExtension.mjs';

export * from './services/routineSchedule.mjs';
// A job on several signals (GET-873): trigger_kind + trigger_config.also, matched by every runner.
export * from './services/routineTriggers.mjs';

// A signal's tag (GET-894): each account-signal kind's tone, label and the line the table shows.
export * from './services/signalTone.mjs';
export { TASK_SIGNAL_KINDS, DETECTED_SIGNAL_KINDS, shownAsSignal } from './services/signalLabels.mjs';
// The built-in signal catalogue: what can start a job, and the trigger each one becomes.
// Public because the base vocabulary is not a Cloud feature; only workspace-defined custom
// signals are, and those load through the cloud seam (GET-1575).
export { signalCatalog, triggerForSignal, signalLabel, SIGNAL_GROUPS, MEETING_PROVIDERS } from './services/signalCatalog.mjs';
export * from './services/nextStepSignals.mjs';
// A deal's plan and its own activity at a shared account (GET-1852): the quiet-deals read.
export { datedStepFromText, planCandidates, dealPlan, dealActivity, PLAN_DEFINITION } from './services/dealPlan.mjs';
export { loadDealScopes, scopedDealActivity, loadDealPlans } from './db/dealPlans.mjs';

// The memory layer (GET-1152): mentions with context, aliases, and who-is-meant resolution.
export * from './memory/index.js';
// Conversation engine v2 (GET-1171, GET-1174): the four passes and the filing, shared by the CLI
// backfill and the worker's live reads; the network's pure parts, shared by the API and the worker.
export { readConversation, sortPass as engineV2SortPass, peopleFor, accountKeyOf, newAccountState, GROUP_LINE, ENGINE_V2_MODELS, ENGINE_V2_FRAMEWORK } from './engineV2/run.mjs';
export { fileConversation, linkCertainMentions, CARD_SECTIONS, CARD_SIGNALS, SALE_FRAMES as ENGINE_V2_SALE_FRAMES, uuidOf as engineV2UuidOf } from './engineV2/file.mjs';
export { parseAnswer as engineV2ParseAnswer } from './engineV2/check.mjs';
export { isNameLike } from './engineV2/names.mjs';
export { pickKnown, renderKnown, renderPromises, knownIsCertain, KNOWN_MAX } from './engineV2/known.mjs';
export { themeNameKey, renderThemeList, parseThemeChoice, cleanThemeName, THEME_LIST_CAP, READER_THEME_CATEGORIES, CONCEPT as THEME_CONCEPT, catalogList, choiceKey } from './engineV2/themeList.mjs';
export { parseHeadcount, normaliseHeadcount, headcountText, HEADCOUNT_PROPERTY } from './engineV2/headcount.mjs';
export { headcountByEntity, backfillHeadcountFromFacts } from './db/headcount.mjs';
export { normaliseSource, sourceObservation, sourceText, SOURCE_CHANNELS, SOURCE_LABEL, SOURCE_PROPERTY } from './engineV2/dealSource.mjs';
export { writtenIcpCriteria, reviewWrittenIcp, writtenIcpSummary, loadWrittenIcpReview, csTeamByEntity, frontMatter as icpFrontMatter, WRITTEN_ICP_DEFINITION } from './services/icpWritten.mjs';
export { normaliseCsTeam, csTeamOf, csTeamObservation, csTeamText, CS_TEAM_PROPERTY } from './engineV2/csTeam.mjs';
export { dealSource, summarizeWinsBySource, sourceGroupKey, WINS_BY_SOURCE_DEFINITION } from './services/dealSource.mjs';
export { RELATIONSHIP_TYPES, relType, relLabel, nameIndex, namesIn, buildNetwork, around, relationshipCue, cueNear, suggestRelationships } from './network/graph.mjs';
// Who we are (GET-1174): the pages about our own company and people, and what each read gets from them.
// A first look at a new person from their mail headers and calendar (GET-1322).
export { parseAddresses, cadenceOf, firstLookDigest, buildFirstLookPrompt } from './context/firstLook.mjs';
// One Google consent for Gmail and Calendar through Composio's Google Super toolkit (GET-1321).
export { GOOGLE_SUPER, superSlug, composioToolkitOf, rememberComposioToolkit, withGoogleSuper } from './services/googleSuper.mjs';
export { DRAFT_MARK, PROFILE_FOLDER, isDraft, withoutDraft, asDraft, pageText, pageTitle, pageSections, buildCompanyPagePrompt, buildPersonPagePrompt, whoWeAreDigest, whoWeAreFor, aboutCompany, COMPETITOR_FOLDER, nameKey, competitorEvidence, buildCompetitorPagePrompt, companyEvidence, isBrandName, notCompetitor, asNotCompetitor, isNotCompetitor, NOT_COMPETITOR_MARK } from './context/selfPages.mjs';
// Topics and consolidated memory (GET-1275, GET-1276): shared by the API (Profile, Memory page) and
// the worker (new calls, the sweep, the backfill command).
export * as memoryTopics from './memory/topics.mjs';
// Themes (GET-1840): facts that say the same thing, grouped into one countable theme per category.
export * as factThemes from './themes/themes.mjs';
export * as themeCatalog from './themes/catalog.mjs';
// Who works where, as memory heard it: left, joined, moved, changed role (GET-1359).
export * as affiliations from './memory/affiliations.mjs';
export * as intelligenceReport from './reports/intelligenceReport.mjs';
export * as backfillReport from './reports/backfillReport.mjs';
// The plans (GET-1445, Free / Team / Managed since GET-1864): the catalogue the api, the worker and the app all read.
export {
  LEVELS, ENTERPRISE, TRIAL, FREE, TEAM_FEATURES, TEAM_FEATURE_NAMES, planIncludes, LEVEL_IDS, PLAN_IDS, NO_PLAN, TOP_LEVEL_ID, LEGACY_PLAN_IDS,
  normalizePlanId as normalizeLevelPlanId, levelById, planDisplayName, nextLevel, isTrialRow, resolvePlan,
  allowanceOf, stripePriceIdFor, levelIdFromPriceId,
} from './planLevels.mjs';
// The ten RevOps domains (GET-1921): every skill, audit area and claim category maps onto one.
export {
  REVOPS_DOMAINS, REVOPS_DOMAIN_IDS, revopsDomain, isRevopsDomain,
  AUDIT_AREA_DOMAINS, domainForAuditArea, CLAIM_CATEGORY_DOMAINS, domainsForClaimCategory,
} from './revopsDomains.mjs';
// How far back history is read, set by the plan (GET-1796).
export { importWindow, BACKFILL_DAYS, DEFAULT_BACKFILL_DAYS, backfillDaysForPlanId, backfillDaysForSubscription } from './backfillWindow.mjs';
// The two meters (GET-1446): usage in dollars at list price and data credits, with their ledger.
export {
  USAGE_MARKUP, USAGE_TOPUP_STEP_USD, USAGE_TOPUP_MAX_USD, CREDIT_TOPUP_STEP, CREDIT_TOPUP_MAX, CREDIT_TOPUP_USD,
  ROLLOVER_MONTHS, BACKFILL_USAGE_USD_PER_UNIT, CREDIT_COSTS, USAGE_CATEGORIES, CREDIT_CATEGORIES, TELEMETRY_FEATURES, ON_US_PREFIX, OWN_MODEL_ID,
  usageUsdFromCost, isBillableUsageRow, usageCategory, withUsageTag, usageTag, enterUsageTag, periodWindows, planGrants,
  topupExpiresAt, runLedger, meterState, parseTopup, topupPriceCents, AI_STEP_ESTIMATE_USD, MIN_RUN_CAP_USD,
  estimateRunUsageUsd, runCapUsd, usageFromDailyRows, creditsFromRows, enrichmentCredits,
  // The conversations meter (GET-1795) and the hidden usage ceiling it leaves model work under.
  CEILING_USD_PER_CONVERSATION, ceilingUsd, HISTORY_GAP_DAYS, CONVERSATION_KINDS, isCountedRead, conversationKind,
  countConversations, conversationMeter,
} from './meters.mjs';
export { chargeAccountSignals } from './db/dataCredits.mjs';
// Promises our side made customers (GET-1856): their check, and the reads agents and the worker use.
export { PROMISE_CHECK_VERSION, PROMISE_CHECK_VOTES, PROMISE_QUESTIONS, deliverableTerms, brainExcerpts, promiseCheckInputs, buildPromiseCheckPrompt, checkPromiseCheck, majorityCheck, checkPromise, promiseCheckValue, promiseCheckCurrent } from './engineV2/promiseCheck.mjs';
export { promiseView, promisesFor, listPromiseClaims, loadPromiseEvidence, savePromiseCheck } from './services/promises.mjs';
export { PROMISE_CATEGORY, promiseOf } from './engineV2/file.mjs';
// Jev calibrated decision model (TypeSafe AI) for confidence-gated syncs.
export { jev, jevKey, jevConfig, JEV_MODEL, JEV_URL, JEV_OPENROUTER_URL, JEV_OPENROUTER_MODEL } from './llm/jev.mjs';

// Settings › Repository and the GTM Brain's "…" menu (GET-1441): the links to the workspace's repo.
import { test } from "node:test";
import assert from "node:assert/strict";
import { brainRepoLink, companyFolder, repoUrl, REPOSITORY_HREF, syncModeOf, workspaceRepoKey, type WorkspaceRepo } from "../src/lib/workspaceRepo.ts";

const repo: WorkspaceRepo = {
  repo: "harborline/gtm", branch: "main", base_path: "Playbooks", auto_sync: true, webhook: false,
  sync_status: "idle", last_error: null, last_synced_at: "2026-11-19T10:00:00Z", last_synced_via: "poll", connected_at: "2026-11-01T10:00:00Z",
};

test("repo links: the repo, or a folder on the connected branch", () => {
  assert.equal(repoUrl(repo), "https://github.com/harborline/gtm");
  assert.equal(repoUrl(repo, "brain"), "https://github.com/harborline/gtm/tree/main/brain");
  assert.equal(repoUrl(repo, "/Playbooks/"), "https://github.com/harborline/gtm/tree/main/Playbooks");
  assert.equal(repoUrl({ repo: "harborline/gtm", branch: "release/q4" }, "Company files"), "https://github.com/harborline/gtm/tree/release%2Fq4/Company%20files");
});

test("company files sync under base_path, Playbooks when it is empty", () => {
  assert.equal(companyFolder(repo), "Playbooks");
  assert.equal(companyFolder({ base_path: "/context/" }), "context");
  assert.equal(companyFolder({ base_path: "" }), "Playbooks");
});

test("the Brain menu: Open in GitHub when connected, else Sync with GitHub to Settings › Repository", () => {
  assert.deepEqual(brainRepoLink(repo), { label: "Open in GitHub", href: "https://github.com/harborline/gtm/tree/main/brain", external: true });
  for (const none of [null, undefined]) {
    assert.deepEqual(brainRepoLink(none), { label: "Sync with GitHub", href: "/settings?section=repository", external: false });
  }
  assert.equal(REPOSITORY_HREF, "/settings?section=repository");
});

test("how it keeps up: a webhook is every push, else hourly, else only when synced by hand", () => {
  assert.equal(syncModeOf({ auto_sync: true, webhook: true }), "push");
  assert.equal(syncModeOf({ auto_sync: true, webhook: false }), "hourly");
  assert.equal(syncModeOf({ auto_sync: false, webhook: true }), "manual");
});

test("the page and the Brain menu share one cache entry", () => {
  assert.deepEqual(workspaceRepoKey("ws1"), ["context-repo", "ws1"]);
  assert.deepEqual(workspaceRepoKey(undefined), ["context-repo", ""]);
});

// GET-1543: the Brain gets a clean home. A new repo is made on GitHub's own page (no token that can
// create repos), and after connecting the screen says what the first sync did.
import { firstSyncLine, newRepoUrl } from "../src/lib/workspaceRepo.ts";

test("a new repo for the Brain: GitHub's own new-repo page, private, named for the company", () => {
  assert.equal(newRepoUrl("Harborline Freight"), "https://github.com/new?name=harborline-freight-gtm-brain&visibility=private&description=Our+GTM+Brain%2C+kept+in+sync+by+Root");
  assert.equal(newRepoUrl(""), "https://github.com/new?name=gtm-brain&visibility=private&description=Our+GTM+Brain%2C+kept+in+sync+by+Root");
});

test("what the first sync did, in one line", () => {
  assert.equal(firstSyncLine({ brain: { folder: "empty", pushed: 12, suggested: 0 } }), "Your Brain is in the repo: 12 files under brain/.");
  assert.equal(firstSyncLine({ brain: { folder: "brain", pushed: 3, suggested: 2 } }), "Joined the Brain already in the repo. 2 differences are suggestions to review.");
  assert.equal(firstSyncLine({ brain: { folder: "brain", pushed: 3, suggested: 0 } }), "Joined the Brain already in the repo.");
  assert.equal(firstSyncLine({ brain: { folder: "other", pushed: 12, suggested: 1 } }), "Your Brain is in brain/. 1 file already there is a suggestion to review.");
  assert.equal(firstSyncLine(null), "Repo connected");
});

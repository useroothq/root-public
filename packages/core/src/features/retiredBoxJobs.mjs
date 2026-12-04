// RevBoxes are retired (GET-1302 took them out of the app, GET-1763 took out their code). Their jobs
// are agent_routines rows with a revbox_id, and the rows stay in the database. Left alone, the engine
// would run an enabled one as an ordinary automation, without the box it was written for. This
// extension (services/automationExtension.mjs) claims those rows and stops any run of one before it
// does anything. The API's lib/routineAccess.mjs rule (cloud/lib/retiredBoxJobs.mjs) keeps them off
// the automation lists. Drop both once no agent_routines row has a revbox_id.

/** Is this agent_routines row a RevBox job? Pure. */
export const isRetiredBoxJob = (routine) => !!routine?.revbox_id;

/** The engine's extension: a RevBox job never runs. */
export const retiredBoxJobsExtension = {
  scoped: isRetiredBoxJob,
  loadScope: async () => ({ ok: false, reason: 'revbox_retired' }),
  reasons: { revbox_retired: 'RevBoxes are retired, so this job no longer runs' },
};

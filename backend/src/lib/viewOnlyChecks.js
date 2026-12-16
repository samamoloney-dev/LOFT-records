// The Safety Manager sees everything HOTC sees but conducts no checking or
// training: these changes are refused for them. Reading, printing, archiving
// and amending a form's date are not affected.
const BLOCKED = [
  // Check forms: issuing, filling in, completing, deleting.
  /^\/api\/checks\/?$/,
  /^\/api\/checks\/[0-9a-f-]{36}(\/(licence-photo|personnel-check|apply-upgrade))?\/?$/,
  /^\/api\/crew\/[^/]+\/planned-checks\/[^/]+\/create-check/,
  /^\/api\/ctl\/[^/]+(\/(override|complete))?\/?$/,
  /^\/api\/instructor-checks(\/[^/]+)?\/?$/,
  /^\/api\/personnel-checks(\/[^/]+)?\/?$/,
  // Training records.
  /^\/api\/flights\/?$/,
  /^\/api\/flights\/[0-9a-f-]{36}(\/(finalize|reopen))?\/?$/,
  /^\/api\/syllabus\/(flight|trainee)\//,
  /^\/api\/ground-school\/trainee\//,
  /^\/api\/ca-training\//,
  /^\/api\/phase4\//,
  /^\/api\/landing-assessment\/[^/]+(\/complete)?\/?$/,
  /^\/api\/survey/,
];

function refusedForViewOnly(method, url) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(method)) return false;
  const path = url.split('?')[0];
  return BLOCKED.some((pattern) => pattern.test(path));
}

const VIEW_ONLY_MESSAGE = 'The Safety Manager can view check and training records but cannot fill them in or sign them';

module.exports = { refusedForViewOnly, VIEW_ONLY_MESSAGE };

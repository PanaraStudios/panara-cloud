// Window events between the ⌘K palette and the page it was opened on.
export const OPEN_DEPLOY_REVIEW = "panara:open-deploy-review";
/** ⌘K's Restart, Start and Stop for the open service: a CustomEvent whose
    detail is "reload", "start" or "stop". The service's menu runs it, with
    the same confirmations as its own items. */
export const RUN_SERVICE_ACTION = "panara:run-service-action";

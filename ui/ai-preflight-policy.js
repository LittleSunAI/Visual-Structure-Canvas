(function(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AiPreflightPolicy = api;
})(typeof window !== "undefined" ? window : globalThis, function() {
  const has = (value) => Array.isArray(value) && value.length > 0;
  const requiresReview = (report) => Boolean(report?.blocked || has(report?.secrets) || has(report?.limitWarnings));
  return {requiresReview, shouldAutoApprove: report => !requiresReview(report)};
});

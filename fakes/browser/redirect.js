/**
 * Sends requests for Google to the dev server. This has to run before any script of the app.
 * "__FAKE_PREFIX__" and "__FAKE_API_PATH__" are replaced by the dev server.
 */
(() => {
  const prefix = "__FAKE_PREFIX__";
  window.__FAKE_API_HOST__ = `${location.origin}${prefix}__FAKE_API_PATH__`;

  // Tells browsers apart, so that each of them can go offline or sign out.
  if (!/(^|; )fake_client=/.test(document.cookie)) {
    document.cookie = `fake_client=${Math.random().toString(36).slice(2)}; path=/`;
  }

  const redirect = (url) =>
    url.replace(/^https:\/\/((?:www\.googleapis|apis\.google|accounts\.google)\.com)\//, `${prefix}google/$1/`);

  const originalFetch = window.fetch;
  window.fetch = (input, init) =>
    originalFetch.call(window, input instanceof Request ? input : redirect(String(input)), init);

  const src = Object.getOwnPropertyDescriptor(HTMLScriptElement.prototype, "src");
  Object.defineProperty(HTMLScriptElement.prototype, "src", {
    ...src,
    set(value) {
      src.set.call(this, redirect(String(value)));
    },
  });
})();

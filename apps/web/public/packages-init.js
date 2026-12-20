(function () {
  var isBot = !!(
    navigator.webdriver ||
    /bingbot|msnbot|adidxbot|googlebot|baiduspider|yandex|duckduckbot|slurp|applebot|bot\b|crawl|spider|headless/i.test(
      navigator.userAgent || ''
    )
  );
  if (
    !isBot &&
    (!window.matchMedia || !window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  ) {
    document.documentElement.classList.add('js-anim');
  }
})();

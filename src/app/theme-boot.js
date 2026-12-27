/* Paints the last used theme before the page is drawn. The theme itself lives
   with the settings, which take a moment to read; without this copy every page
   would flash the default colours first. A classic script, so it runs at once. */
try {
  const paint = JSON.parse(localStorage.getItem('theme-paint'));
  if (paint) {
    const root = document.documentElement;
    root.dataset.glass = paint.glass;
    root.dataset.scene = paint.scene ?? '';
    root.dataset.scheme = paint.scheme;
    root.style.colorScheme = paint.scheme;
    for (const [name, value] of Object.entries(paint.vars)) root.style.setProperty(name, value);
  }
} catch { /* the defaults in base.css stand */ }

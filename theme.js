/* apply saved theme before first paint (no flash) */
try {
  var t = localStorage.getItem('theme');
  if (t !== 'light' && t !== 'dark') t = matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', t);
  var a = localStorage.getItem('tp-accent');
  if (a) document.documentElement.setAttribute('data-accent', a);
} catch (e) {}

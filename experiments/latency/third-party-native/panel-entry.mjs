const controls = `
  <button id="choose-app" type="button" disabled>Install .app folder</button>
  <input id="app-bundle" type="file" webkitdirectory hidden>
  <span id="app-result" role="status"></span>`;

export function injectImporterControls(html) {
  if (html.includes('id="app-bundle"')) return html;
  if (!html.includes('</nav>')) throw new Error('Panel entry has no controls container');
  return html.replace('</nav>', controls + '\n</nav>');
}

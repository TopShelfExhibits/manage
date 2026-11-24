// Printing is one app-wide mode: on while the browser prints, however printing started (a page's
// Print action, Ctrl+P, the browser menu). Views resolve their print variant while it is on
// (DataView, PacklistTable), and the print stylesheet (styles.css, @media print) lays the page out
// for paper. Vue updates the page inside 'beforeprint', before the browser captures it.
export const printState = Vue.reactive({ active: false });

window.addEventListener('beforeprint', () => { printState.active = true; });
window.addEventListener('afterprint', () => { printState.active = false; });

// This is the entire editable site. The coding agent rewrites this project when a
// visitor submits a prompt. The input box itself is NOT here — the control-plane
// server injects it into every page, so it can never be removed from here.
document.querySelector("#app").innerHTML = `
  <h1>a blank-ish page</h1>
  <p>ask for a change using the box below.</p>
`;

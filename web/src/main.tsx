import { render } from "preact";
import { useState } from "preact/hooks";
import { Call } from "./call";
import { Screen } from "./screens";
import { language } from "./texts";
import { Household } from "./window";
import "./style.css";

/** One call between two links of `neod test-links`. Issue 9 replaces it with calls between people. */
function TestCall({ grant }: { grant: string }) {
  const [call] = useState(() => new Call(grant, (view) => setView(view)));
  const [view, setView] = useState(call.view);
  return <Screen call={call} view={view} />;
}

document.documentElement.lang = language;
// Another link in the same tab is another beginning.
addEventListener("hashchange", () => location.reload());

const link = new URLSearchParams(location.hash.slice(1));
const token = link.get("invite");
render(
  location.hash && token === null ? <TestCall grant={location.hash.slice(1)} />
    : <Household invitation={token ? { token, device: link.has("device") } : undefined} />,
  document.getElementById("app")!,
);

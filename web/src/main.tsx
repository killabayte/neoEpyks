import { render } from "preact";
import { useState } from "preact/hooks";
import { Call } from "./call";
import { Screen } from "./screens";
import { language } from "./texts";
import "./style.css";

function App() {
  const [call] = useState(() => new Call(location.hash.slice(1), (view) => setView(view)));
  const [view, setView] = useState(call.view);
  return <Screen call={call} view={view} />;
}

document.documentElement.lang = language;
// Another link in the same tab is another call.
addEventListener("hashchange", () => location.reload());
render(<App />, document.getElementById("app")!);

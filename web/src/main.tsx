import { render } from "preact";
import { language } from "./texts";
import { Household } from "./window";
import "./style.css";

document.documentElement.lang = language;
// Another link in the same tab is another beginning.
addEventListener("hashchange", () => location.reload());

const link = new URLSearchParams(location.hash.slice(1));
const token = link.get("invite");
render(
  <Household invitation={token ? { token, device: link.has("device") } : undefined} />,
  document.getElementById("app")!,
);

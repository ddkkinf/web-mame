import { render } from "preact";
import { App } from "./components/App";
import "./home.css";

render(<App />, document.getElementById("app") as HTMLElement);

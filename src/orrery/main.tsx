import { createRoot } from "react-dom/client";
import { App } from "./App";
import { PRODUCT_NAME } from "./name";
import "./styles/index.css";

document.title = PRODUCT_NAME;

createRoot(document.getElementById("orrery-root")!).render(
  <App pathname={window.location.pathname} />,
);

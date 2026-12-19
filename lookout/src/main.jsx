import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import "./index.css";
import { installModalExit } from "./modalExit.js";

installModalExit();




createRoot(document.getElementById("root")).render(<StrictMode>
    <App />
  </StrictMode>);
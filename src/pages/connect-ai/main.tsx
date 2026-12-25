import React from "react";
import ReactDOM from "react-dom/client";
import "../../index.css";
import "../../i18n";
import { ConnectAi } from "./ConnectAi";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <div className="w-screen h-screen flex items-center justify-center bg-gray-300">
      <div className="p-12 bg-white">
        {/* Other sites shouldn't be able to put this page in a frame and trick the user into pressing the button. */}
        {window.top === window.self ? <ConnectAi request={location.hash.slice(1)} /> : undefined}
      </div>
    </div>
  </React.StrictMode>,
);

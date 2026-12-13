import { render } from "solid-js/web";
import { App } from "./App";
import { APIClient } from "./api/client";
import { AuthGate } from "./auth/google";
import { createThemeController } from "./theme";
import { startOverlayHistory } from "./ui/overlay-history";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("Sema root element is missing");
startOverlayHistory();

render(() => {
  const theme = createThemeController();
  return (
    <AuthGate
      onSignedInChange={(signedIn) =>
        theme.setTopSurface(signedIn ? "chrome" : "page")
      }
    >
      {(signOut) => (
        <App signOut={signOut} theme={theme} api={new APIClient()} />
      )}
    </AuthGate>
  );
}, root);

if ("serviceWorker" in navigator && import.meta.env.PROD)
  navigator.serviceWorker.register("/sw.js");

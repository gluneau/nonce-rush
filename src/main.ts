import "./styles.css";
import { Game } from "./game/game";

const canvas = document.getElementById("game-canvas") as HTMLCanvasElement | null;
const loaderText = document.getElementById("loader-text");
const loaderFill = document.getElementById("loader-fill");

function fail(message: string): void {
  if (loaderText) loaderText.textContent = message;
  if (loaderFill) loaderFill.style.background = "#ff4254";
  const loader = document.getElementById("loader");
  if (loader) {
    let detail = loader.querySelector<HTMLElement>(".loader-detail");
    if (!detail) {
      detail = document.createElement("p");
      detail.className = "loader-detail";
      detail.style.cssText = "margin:14px 0 0;font-size:12.5px;line-height:1.55;color:rgba(247,242,232,.68);text-align:center;max-width:34ch;";
      loader.querySelector(".loader-inner")?.appendChild(detail);
    }
    detail.textContent = message;
  }
}

try {
  if (!canvas) throw new Error("Canvas missing");
  const game = new Game(canvas);
  // Keep a handle for hot reload / debugging.
  (window as unknown as { __game?: Game }).__game = game;
  game.init().catch((err) => {
    console.error("[NonceRush] init failed", err);
    fail("The renderer could not initialise. Enable WebGL2 or try a recent version of Chrome, Safari, Firefox or Edge, then reload.");
  });
} catch (err) {
  console.error("[NonceRush] fatal", err);
  fail("WebGL2 is required to run Nonce Rush. Please enable hardware acceleration or open this page in a recent browser.");
}

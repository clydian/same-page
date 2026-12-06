const setup = document.currentScript.dataset;
const status = document.getElementById("payment-status");
const retry = document.getElementById("payment-retry");
let completed = false;

function show(message, canRetry = false) {
  window.clearTimeout(deadline);
  status.textContent = message;
  retry.hidden = !canRetry;
}

const deadline = window.setTimeout(() => show(setup.failed, true), 20_000);
retry.addEventListener("click", () => window.location.reload());

const sdk = document.createElement("script");
sdk.src = "https://cdn.paddle.com/paddle/v2/paddle.js";
sdk.addEventListener("error", () => show(setup.failed, true));
sdk.addEventListener("load", () => {
  try {
    const paddle = window.Paddle;
    paddle.Environment.set("production");
    // Paddle reads _ptxn from this URL. Supplying our own items or transaction overrides that behavior.
    paddle.Initialize({
      token: setup.token,
      checkout: { settings: { displayMode: "overlay", variant: "one-page", showAddDiscounts: true } },
      eventCallback({ name }) {
        if (completed) return;
        switch (name) {
          case "checkout.loaded": show(setup.opened); break;
          case "checkout.closed": show(setup.closed, true); break;
          case "checkout.error": show(setup.failed, true); break;
          case "checkout.completed":
            completed = true;
            show(setup.completed);
            break;
        }
      },
    });
  } catch {
    show(setup.failed, true);
  }
});
document.head.append(sdk);

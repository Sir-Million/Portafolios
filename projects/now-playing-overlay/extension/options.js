const $ = (selector) => document.querySelector(selector);
const tokenField = $("#token");

async function sendMessage(message) {
  const result = await chrome.runtime.sendMessage(message);
  if (result && result.error) throw new Error(result.error);
  return result;
}

function setStatus(message, isError = false) {
  const status = $("#status-message");
  status.textContent = message;
  status.classList.toggle("is-error", isError);
}

async function initialize() {
  try {
    const result = await sendMessage({ type: "GET_DIAGNOSTICS" });
    $("#server-origin").textContent = result.serverOrigin;
    if (result.tokenConfigured) {
      setStatus("Hay un token guardado en el almacenamiento local de la extensión.");
    } else {
      setStatus("El token se detectará al conectar con el servidor local.");
    }
  } catch (error) {
    setStatus(`No se pudo leer la configuración: ${error.message}`, true);
  }
}

$("#show-token").addEventListener("change", (event) => {
  tokenField.type = event.target.checked ? "text" : "password";
});

$("#save-token").addEventListener("click", async () => {
  const token = tokenField.value.trim();
  if (!token) return setStatus("Pega el token copiado desde el panel local.", true);
  try {
    const result = await sendMessage({ type: "SAVE_TOKEN", token });
    if (!result.saved) return setStatus(result.error, true);
    tokenField.value = "";
    setStatus("Token guardado. La extensión intentará enviar la próxima actualización de YouTube.");
  } catch (error) {
    setStatus(`No se pudo guardar el token: ${error.message}`, true);
  }
});

$("#check-server").addEventListener("click", async () => {
  setStatus("Conectando con el servidor local y detectando el token…");
  try {
    const result = await sendMessage({ type: "CHECK_SERVER" });
    if (result.connected && !result.authenticated) {
      setStatus("Servidor disponible; no se pudo obtener el token automáticamente.");
    } else if (result.connected) {
      setStatus(`Servidor conectado · estado actual: ${result.status}.`);
    } else {
      setStatus(`No se pudo conectar: ${result.error}`, true);
    }
  } catch (error) {
    setStatus(`Falló la prueba: ${error.message}`, true);
  }
});

initialize();

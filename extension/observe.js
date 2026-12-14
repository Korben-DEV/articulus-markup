"use strict";

(() => {
  if (!/^\/(?:Unit\/Unit|Project\/Titul)\/\d+\/?$/i.test(location.pathname)) return;
  const $ = window.jQuery;
  if (!$) return;

  // Сообщает расширению результат штатных запросов редактора.
  // Данные статьи и адрес запроса в ответ не включаются.
  $(document).on("ajaxComplete.journalAutopilot", (_event, xhr, settings) => {
    const url = new URL(settings.url, location.href);
    const action = url.pathname.toLowerCase();
    if (url.origin !== location.origin ||
        !["/unit/savetree", "/unit/addunit", "/unit/getunituo"].includes(action)) return;
    const values = new URLSearchParams(typeof settings.data === "string" ? settings.data : "");
    const result = xhr.responseJSON;
    const errors = Array.isArray(result?.errorsMessages)
      ? result.errorsMessages.map(value => String(value)).join(" ")
      : typeof result?.errorsMessages === "string" ? result.errorsMessages : "";
    document.dispatchEvent(new CustomEvent("journal-autopilot:unit-result", {
      detail: JSON.stringify({
        action,
        unitId: values.get("id"),
        order: values.get("unitKeyVm[unitOrder]"),
        ok: xhr.status >= 200 && xhr.status < 300 && result?.success === true,
        status: xhr.status,
        error: errors.slice(0, 400),
      }),
    }));
  });
  document.addEventListener("journal-autopilot:restore-editor", () => {
    if (typeof window.delOverlay === "function") window.delOverlay();
  });
  document.addEventListener("journal-autopilot:open-unit", event => {
    const order = Number(event.detail);
    if (!Number.isSafeInteger(order) || order < 1 || typeof window.getUnitUO !== "function") return;
    const current = Number(document.getElementById("a-unit-target")?.dataset.uo || 0);
    const orders = [...document.querySelectorAll("#unit_nav a[href]")]
      .map(link => /^javascript:getUnitUO\((\d+)\)$/.exec(link.getAttribute("href")))
      .filter(Boolean).map(match => Number(match[1]));
    if (current && order <= Math.max(current, ...orders)) window.getUnitUO(order);
  });
  document.documentElement.dataset.journalAutopilotObserver = "1";
})();


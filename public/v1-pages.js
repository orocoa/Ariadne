"use strict";

// Composition only: each domain owns its page state; shared services never
// reach into another controller or decide whether a domain write succeeded.
(function () {
  const { page, isEmbeddedDetail, sheet, RuntimeGate } = window.AriadnePageServices;
  if (isEmbeddedDetail) document.body.classList.add("v1-embedded-detail");
  let controller;
  const navigation = window.AriadnePageNavigation.create({ page, isEmbeddedDetail,
    refreshLibrary: () => controller?.refresh(),
  });
  // The two overview conversations own their own controllers and only
  // share navigation. Neither should instantiate a detail or import page.
  if (["personal", "personal-import", "candidate-detail"].includes(page)) {
    controller = window.AriadneCandidatePages.create(navigation);
  } else if (["jd", "job-import", "job-detail"].includes(page)) {
    controller = window.AriadneJobPages.create(navigation);
  }
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    document.querySelectorAll(".v1-bottom-sheet:not(.hidden)").forEach(element => sheet(false, element.id));
    document.querySelectorAll(".v1-menu[open]").forEach(menu => menu.removeAttribute("open"));
  });
  navigation.installMiniSidebar();
  navigation.installMenuBehavior();
  navigation.installDetailCardOverlay();
  navigation.installCardPageTransitions();
  if (!controller) return;
  RuntimeGate.subscribe(controller.runtimeChanged);
  Promise.resolve().then(() => controller.initialize?.()).catch(error => {
    const message = document.querySelector(".v1-inline-message");
    if (message) { message.textContent = `页面初始化失败：${window.AriadneContentDatabase?.errorCopy(error) || error.message}`; message.classList.add("error"); }
  });
})();

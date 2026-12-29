"use strict";

// Textareas have no hidden row identifiers. Only exact, unused matches can
// carry a source citation across a reorder. Keep new IDs stable across previews.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.AriadneCardEdits = api;
}(globalThis, function createCardEdits() {
  const normalize = value => String(value ?? "").replace(/\r\n?/g, "\n").trim();

  function reconcile(original, input, field, idField, makeRow) {
    const text = normalize(Array.isArray(input) ? input.join("\n") : input);
    if (text === normalize(original.map(row => row[field]).join("\n"))) return structuredClone(original);
    const available = new Map(), reserved = new Set(original.map(row => row[idField]));
    for (const row of original) {
      const key = normalize(row[field]);
      if (!available.has(key)) available.set(key, []);
      available.get(key).push(row);
    }
    // Consume duplicates in their original order, once per occurrence.
    for (const rows of available.values()) rows.reverse();
    const lines = text.split("\n").map(normalize).filter(Boolean);
    const matches = lines.map(line => available.get(line)?.pop());
    return lines.map((line, index) => {
      if (matches[index]) return structuredClone(matches[index]);
      const allocate = prefix => {
        const base = prefix + "-" + (index + 1);
        let id = base, suffix = 1;
        while (reserved.has(id)) id = base + "-" + (++suffix);
        reserved.add(id);
        return id;
      };
      return makeRow(line, allocate);
    });
  }

  function facts(original = [], input) {
    return reconcile(original, input, "value", "fact_id", (value, allocate) =>
      ({ fact_id: allocate("user-fact"), label: "用户补充", value }));
  }

  function requirements(original = [], input, prefix = "job-user-requirement") {
    return reconcile(original, input, "detail", "requirement_id", (detail, allocate) => ({
      requirement_id: allocate(prefix), label: detail.length > 36 ? detail.slice(0, 34) + "…" : detail,
      detail, grounding_refs: [], content_origin: "HUMAN_EDITED",
    }));
  }

  function jobFields(original, value) {
    return {
      title: value("title").trim(),
      company: value("company").trim() || null,
      location: value("location").trim() || null,
      summary: value("summary").trim() || null,
      requirements: requirements(original.requirements, value("requirements")),
    };
  }

  return Object.freeze({ facts, requirements, jobFields });
}));

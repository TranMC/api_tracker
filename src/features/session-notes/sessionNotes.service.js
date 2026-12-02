import {
  getSheetData,
  getSheetHeaders,
  appendSheetRows,
  updateSheetRow,
  deleteSheetRow,
  ensureSheetExists,
} from "../../common/sheets.dao.js";
import { normalizeDate } from "../../common/date.util.js";

const SHEET_NAME = "SessionNotes";
const NOTE_HEADERS = [
  "id",
  "classId",
  "className",
  "sessionDate",
  "slotId",
  "content",
  "category",
  "priority",
  "pinned",
  "resolved",
  "resolvedBy",
  "resolvedAt",
  "createdBy",
  "createdByName",
  "createdAt",
  "updatedAt",
];

let isInitialized = false;
async function initSheetIfNeeded() {
  if (!isInitialized) {
    try {
      await ensureSheetExists(SHEET_NAME, NOTE_HEADERS);
      isInitialized = true;
    } catch (e) {
      console.warn("[SessionNotesService] ensureSheetExists warning:", e.message);
    }
  }
}

function toBoolString(val, fallback = "false") {
  if (val === undefined || val === null || val === "") return fallback;
  if (typeof val === "boolean") return val ? "true" : "false";
  return String(val).trim().toLowerCase() === "true" ? "true" : "false";
}

export async function getSessionNotes({ classId, date, resolved, includePinned } = {}) {
  await initSheetIfNeeded();
  let data = [];
  try {
    data = await getSheetData(SHEET_NAME);
  } catch (err) {
    console.warn("[SessionNotesService] Error getting session notes:", err.message);
    return [];
  }

  const normQueryDate = date ? normalizeDate(date) : "";
  const shouldIncludePinned = includePinned === true || String(includePinned).toLowerCase() === "true";

  const filtered = data.filter((item) => {
    if (!item || !item.id) return false;

    if (classId && String(item.classId || "").trim() !== String(classId).trim()) {
      return false;
    }

    const itemResolved = toBoolString(item.resolved, "false");
    if (resolved !== undefined && resolved !== "") {
      const targetResolved = toBoolString(resolved, "false");
      if (itemResolved !== targetResolved) {
        return false;
      }
    }

    if (normQueryDate) {
      const itemDate = normalizeDate(item.sessionDate);
      const isSameDate = itemDate === normQueryDate;
      const isCarriedPin =
        shouldIncludePinned &&
        toBoolString(item.pinned, "false") === "true" &&
        itemResolved !== "true";

      if (!isSameDate && !isCarriedPin) {
        return false;
      }
    }

    return true;
  });

  // Sắp xếp: chưa xử lý lên trước -> ưu tiên cao -> ghim -> mới nhất
  return filtered.sort((a, b) => {
    const resA = toBoolString(a.resolved) === "true" ? 1 : 0;
    const resB = toBoolString(b.resolved) === "true" ? 1 : 0;
    if (resA !== resB) return resA - resB;

    const priA = a.priority === "high" ? 0 : 1;
    const priB = b.priority === "high" ? 0 : 1;
    if (priA !== priB) return priA - priB;

    const pinA = toBoolString(a.pinned) === "true" ? 0 : 1;
    const pinB = toBoolString(b.pinned) === "true" ? 0 : 1;
    if (pinA !== pinB) return pinA - pinB;

    return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
  });
}

export async function createSessionNote(noteData) {
  await initSheetIfNeeded();
  const headers = await getSheetHeaders(SHEET_NAME, NOTE_HEADERS);
  const now = new Date().toISOString();

  const id =
    noteData.id || `sn_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

  const newRecord = {
    id,
    classId: String(noteData.classId || "").trim(),
    className: String(noteData.className || "").trim(),
    sessionDate: noteData.sessionDate ? normalizeDate(noteData.sessionDate) : "",
    slotId: String(noteData.slotId || "").trim(),
    content: String(noteData.content || "").trim(),
    category: String(noteData.category || "general").trim() || "general",
    priority: noteData.priority === "high" ? "high" : "normal",
    pinned: toBoolString(noteData.pinned, "false"),
    resolved: "false",
    resolvedBy: "",
    resolvedAt: "",
    createdBy: String(noteData.createdBy || "").trim(),
    createdByName: String(noteData.createdByName || "").trim(),
    createdAt: noteData.createdAt || now,
    updatedAt: now,
  };

  const rowValues = headers.map((h) => (newRecord[h] !== undefined ? String(newRecord[h]) : ""));
  await appendSheetRows(SHEET_NAME, [rowValues]);
  return newRecord;
}

export async function updateSessionNoteById(id, updateData) {
  await initSheetIfNeeded();
  const data = await getSheetData(SHEET_NAME);
  const rowIndex = data.findIndex((item) => String(item.id || "").trim() === String(id).trim());

  if (rowIndex === -1) {
    return null;
  }

  const headers = await getSheetHeaders(SHEET_NAME, NOTE_HEADERS);
  const now = new Date().toISOString();
  const current = data[rowIndex];

  const next = {
    ...current,
    ...updateData,
    updatedAt: now,
  };

  if (updateData.pinned !== undefined) {
    next.pinned = toBoolString(updateData.pinned, "false");
  }

  if (updateData.resolved !== undefined) {
    const resolvedStr = toBoolString(updateData.resolved, "false");
    next.resolved = resolvedStr;
    if (resolvedStr === "true") {
      next.resolvedAt = updateData.resolvedAt || now;
      next.resolvedBy = updateData.resolvedBy !== undefined ? String(updateData.resolvedBy) : (current.resolvedBy || "");
    } else {
      next.resolvedAt = "";
      next.resolvedBy = "";
    }
  }

  if (updateData.content !== undefined) {
    next.content = String(updateData.content).trim();
  }

  const rowValues = headers.map((h) => (next[h] !== undefined ? String(next[h]) : ""));
  await updateSheetRow(SHEET_NAME, rowIndex, rowValues);
  return next;
}

export async function deleteSessionNoteById(id) {
  await initSheetIfNeeded();
  const data = await getSheetData(SHEET_NAME);
  const rowIndex = data.findIndex((item) => String(item.id || "").trim() === String(id).trim());

  if (rowIndex === -1) {
    return false;
  }

  await deleteSheetRow(SHEET_NAME, rowIndex);
  return true;
}

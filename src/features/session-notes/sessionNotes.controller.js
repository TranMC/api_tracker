import {
  getSessionNotes,
  createSessionNote,
  updateSessionNoteById,
  deleteSessionNoteById,
} from "./sessionNotes.service.js";

export async function getSessionNotesHandler(req, res, next) {
  try {
    const { classId, date, resolved, includePinned } = req.query;
    const notes = await getSessionNotes({ classId, date, resolved, includePinned });
    res.json(notes);
  } catch (err) {
    next(err);
  }
}

export async function createSessionNoteHandler(req, res, next) {
  try {
    const { classId, content } = req.body;
    if (!classId || !String(content || "").trim()) {
      return res.status(400).json({ error: "Missing required fields: classId, content" });
    }
    const created = await createSessionNote(req.body);
    res.status(201).json(created);
  } catch (err) {
    next(err);
  }
}

export async function updateSessionNoteHandler(req, res, next) {
  try {
    const { id } = req.params;
    const updated = await updateSessionNoteById(id, req.body);
    if (!updated) {
      return res.status(404).json({ error: "Session note not found" });
    }
    res.json(updated);
  } catch (err) {
    next(err);
  }
}

export async function deleteSessionNoteHandler(req, res, next) {
  try {
    const { id } = req.params;
    const success = await deleteSessionNoteById(id);
    if (!success) {
      return res.status(404).json({ error: "Session note not found" });
    }
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
}

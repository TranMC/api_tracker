import { Router } from "express";
import {
  getSessionNotesHandler,
  createSessionNoteHandler,
  updateSessionNoteHandler,
  deleteSessionNoteHandler,
} from "./sessionNotes.controller.js";

const router = Router();

router.get("/", getSessionNotesHandler);
router.post("/", createSessionNoteHandler);
router.patch("/:id", updateSessionNoteHandler);
router.delete("/:id", deleteSessionNoteHandler);

export default router;

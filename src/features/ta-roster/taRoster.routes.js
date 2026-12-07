import { Router } from "express";
import {
  getWeekRosterHandler,
  addAssignmentHandler,
  replaceAssignmentHandler,
  removeAssignmentHandler,
  copyPreviousWeekHandler,
  setWeekLockHandler,
} from "./taRoster.controller.js";

const router = Router();

router.get("/", getWeekRosterHandler);
router.post("/", addAssignmentHandler);
router.post("/copy-previous", copyPreviousWeekHandler);
router.put("/week-lock", setWeekLockHandler);
router.patch("/:id", replaceAssignmentHandler);
router.delete("/:id", removeAssignmentHandler);

export default router;

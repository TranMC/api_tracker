import {
  getWeekRoster,
  getMonthRoster,
  addRosterAssignment,
  replaceRosterAssignment,
  removeRosterAssignment,
  copyPreviousWeekRoster,
  setWeekLock,
} from "./taRoster.service.js";

function getRequesterUsername(req) {
  return (
    req.headers["x-requester-username"] ||
    req.query.requester ||
    req.body?.requester ||
    ""
  );
}

function handleControllerError(err, res, next) {
  if (err && err.status) {
    return res.status(err.status).json({ error: err.message });
  }
  return next(err);
}

export async function getWeekRosterHandler(req, res, next) {
  try {
    const data = req.query.month
      ? await getMonthRoster(req.query.month)
      : await getWeekRoster(req.query.week);
    res.json(data);
  } catch (err) {
    handleControllerError(err, res, next);
  }
}

export async function addAssignmentHandler(req, res, next) {
  try {
    const requester = getRequesterUsername(req);
    const { date, slotId, username } = req.body || {};
    const created = await addRosterAssignment(
      { date, slotId, targetUsername: username },
      requester
    );
    res.status(201).json(created);
  } catch (err) {
    handleControllerError(err, res, next);
  }
}

export async function replaceAssignmentHandler(req, res, next) {
  try {
    const requester = getRequesterUsername(req);
    const { id } = req.params;
    const { username } = req.body || {};
    const updated = await replaceRosterAssignment(
      id,
      { targetUsername: username },
      requester
    );
    res.json(updated);
  } catch (err) {
    handleControllerError(err, res, next);
  }
}

export async function removeAssignmentHandler(req, res, next) {
  try {
    const requester = getRequesterUsername(req);
    const { id } = req.params;
    const reason = req.query.reason ?? req.body?.reason ?? "";
    const result = await removeRosterAssignment(id, { reason }, requester);
    res.json(result);
  } catch (err) {
    handleControllerError(err, res, next);
  }
}

export async function copyPreviousWeekHandler(req, res, next) {
  try {
    const requester = getRequesterUsername(req);
    const { targetWeekStart, sourceWeekStart, scope } = req.body || {};
    const result = await copyPreviousWeekRoster(
      { targetWeekStart, sourceWeekStart, scope },
      requester
    );
    res.json(result);
  } catch (err) {
    handleControllerError(err, res, next);
  }
}

export async function setWeekLockHandler(req, res, next) {
  try {
    const requester = getRequesterUsername(req);
    const { weekStart, locked } = req.body || {};
    const result = await setWeekLock({ weekStart, locked }, requester);
    res.json(result);
  } catch (err) {
    handleControllerError(err, res, next);
  }
}

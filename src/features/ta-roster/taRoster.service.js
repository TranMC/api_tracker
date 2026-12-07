import {
  getSheetData,
  getSheetHeaders,
  appendSheetRows,
  updateSheetRow,
  deleteSheetRow,
  ensureSheetExists,
} from "../../common/sheets.dao.js";
import { getTodayVNString, formatTimestampVN } from "../../common/date.util.js";
import { sendMail } from "../../config/mailer.js";
import { firebaseAdmin } from "../../config/firebase.js";
import { ENV } from "../../config/env.js";
import { normalizeUser } from "../auth/auth.service.js";
import { getSettings } from "../settings/settings.service.js";

const ROSTER_SHEET = "TARoster";
const ROSTER_HEADERS = [
  "id",
  "weekStart",
  "date",
  "slotId",
  "username",
  "fullName",
  "source",
  "createdBy",
  "updatedBy",
  "createdAt",
  "updatedAt",
];

const WEEKS_SHEET = "TARosterWeeks";
const WEEKS_HEADERS = ["weekStart", "locked", "lockedBy", "lockedAt", "updatedAt"];

export const MAX_TA_PER_SLOT = 2;

export const ROSTER_SLOTS_MAP = {
  evening_18_1930: {
    id: "evening_18_1930",
    label: "Ca 1 (18:00 - 19:30)",
    shortLabel: "18:00 - 19:30",
    startTime: "18:00",
    endTime: "19:30",
    hours: 1.5,
  },
  evening_1930_21: {
    id: "evening_1930_21",
    label: "Ca 2 (19:30 - 21:00)",
    shortLabel: "19:30 - 21:00",
    startTime: "19:30",
    endTime: "21:00",
    hours: 1.5,
  },
};

const DAY_LABELS = {
  1: "Thứ 2",
  2: "Thứ 3",
  3: "Thứ 4",
  4: "Thứ 5",
  5: "Thứ 6",
};

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function createHttpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

let initPromise = null;
async function initSheetsIfNeeded() {
  if (!initPromise) {
    initPromise = Promise.all([
      ensureSheetExists(ROSTER_SHEET, ROSTER_HEADERS),
      ensureSheetExists(WEEKS_SHEET, WEEKS_HEADERS),
    ]).catch((err) => {
      initPromise = null;
      console.warn("[TaRosterService] ensureSheetExists warning:", err.message);
    });
  }
  await initPromise;
}

export function parseYMD(str) {
  if (!str || typeof str !== "string") return null;
  const trimmed = str.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  const [y, m, d] = trimmed.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  if (
    dt.getFullYear() !== y ||
    dt.getMonth() !== m - 1 ||
    dt.getDate() !== d
  ) {
    return null;
  }
  return dt;
}

export function formatYMD(dt) {
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const d = String(dt.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function getMondayYMD(dateStr) {
  const dt = parseYMD(dateStr);
  if (!dt) {
    throw createHttpError(400, "Định dạng ngày không hợp lệ (cần YYYY-MM-DD)");
  }
  const day = dt.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  const monday = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() + diff);
  return formatYMD(monday);
}

export function addDaysYMD(dateStr, days) {
  const dt = parseYMD(dateStr);
  if (!dt) {
    throw createHttpError(400, "Định dạng ngày không hợp lệ (cần YYYY-MM-DD)");
  }
  const next = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() + days);
  return formatYMD(next);
}

export function diffDaysYMD(startStr, endStr) {
  const d1 = parseYMD(startStr);
  const d2 = parseYMD(endStr);
  if (!d1 || !d2) return NaN;
  return Math.round((d2.getTime() - d1.getTime()) / 86400000);
}

export function validateWeekdayDate(dateStr) {
  const dt = parseYMD(dateStr);
  if (!dt) {
    throw createHttpError(400, "Ngày trực không hợp lệ (cần YYYY-MM-DD)");
  }
  const day = dt.getDay();
  if (day < 1 || day > 5) {
    throw createHttpError(400, "Lịch trực chỉ áp dụng từ Thứ 2 đến Thứ 6");
  }
  return dt;
}

function normalizeWeekMetaRow(row, weekStart) {
  if (!row) {
    return { weekStart, locked: false, lockedBy: "", lockedAt: "" };
  }
  return {
    weekStart: String(row.weekStart || weekStart).trim(),
    locked: String(row.locked || "").trim().toLowerCase() === "true",
    lockedBy: String(row.lockedBy || "").trim(),
    lockedAt: String(row.lockedAt || "").trim(),
  };
}

function normalizeAssignmentRow(row) {
  const date = String(row.date || "").trim();
  return {
    id: String(row.id || "").trim(),
    weekStart: String(row.weekStart || "").trim() || (parseYMD(date) ? getMondayYMD(date) : ""),
    date,
    slotId: String(row.slotId || "").trim(),
    username: String(row.username || "").trim(),
    fullName: String(row.fullName || row.username || "").trim(),
    source: String(row.source || "self").trim() || "self",
    createdBy: String(row.createdBy || "").trim(),
    updatedBy: String(row.updatedBy || "").trim(),
    createdAt: String(row.createdAt || "").trim(),
    updatedAt: String(row.updatedAt || "").trim(),
  };
}

async function resolveRequester(requesterUsername) {
  const clean = String(requesterUsername || "").trim();
  if (!clean) {
    throw createHttpError(401, "Thiếu thông tin tài khoản thực hiện thao tác");
  }
  const accounts = await getSheetData("accounts");
  const found = accounts.find(
    (acc) => String(acc.username || "").trim().toLowerCase() === clean.toLowerCase()
  );
  if (!found) {
    throw createHttpError(401, "Tài khoản không hợp lệ");
  }
  const normalized = normalizeUser(found);
  return {
    ...normalized,
    isAdmin: normalized.role === "admin",
    accounts,
  };
}

function findAccountByUsername(accounts, username) {
  const target = String(username || "").trim().toLowerCase();
  if (!target) return null;
  const raw = accounts.find(
    (acc) => String(acc.username || "").trim().toLowerCase() === target
  );
  return raw ? normalizeUser(raw) : null;
}

async function getAdminRecipients() {
  const accounts = await getSheetData("accounts");
  const adminAccounts = accounts.filter(
    (acc) => String(acc.role || acc.Role || "").trim().toLowerCase() === "admin"
  );

  const adminEmailSet = new Set();
  const adminUsernames = new Set();

  for (const acc of adminAccounts) {
    const uname = String(acc.username || "").trim().toLowerCase();
    if (uname) adminUsernames.add(uname);
    const email = String(acc.email || acc.Email || "").trim();
    if (email && EMAIL_REGEX.test(email)) {
      adminEmailSet.add(email);
    }
  }

  if (adminEmailSet.size === 0 && ENV.EMAIL_USER && EMAIL_REGEX.test(ENV.EMAIL_USER.trim())) {
    adminEmailSet.add(ENV.EMAIL_USER.trim());
  }

  return {
    adminEmails: Array.from(adminEmailSet),
    adminUsernames,
  };
}

function getClientRosterLink(weekStart) {
  const clientUrl =
    (Array.isArray(ENV.CORS_ORIGINS) &&
      ENV.CORS_ORIGINS.find((u) => typeof u === "string" && u.startsWith("https://"))) ||
    (Array.isArray(ENV.CORS_ORIGINS) && ENV.CORS_ORIGINS[0]) ||
    "http://localhost:5173";
  const cleanClientUrl = String(clientUrl).replace(/\/+$/, "");
  return `${cleanClientUrl}/dashboard?week=${encodeURIComponent(weekStart)}#ta-roster-section`;
}

async function sendAdminAlerts({ adminEmails, adminUsernames, subject, textBody, htmlBody, pushTitle, pushBody, link }) {
  let emailSent = false;
  let pushSent = false;

  if (adminEmails.length > 0) {
    const results = await Promise.allSettled(
      adminEmails.map((to) =>
        sendMail({
          to,
          subject,
          text: textBody,
          html: htmlBody,
        })
      )
    );
    emailSent = results.some((r) => r.status === "fulfilled" && r.value !== null);
  }

  if (firebaseAdmin && adminUsernames.size > 0) {
    try {
      const fcmRows = await getSheetData("FCMTokens");
      const tokens = fcmRows
        .filter(
          (r) =>
            r.token &&
            adminUsernames.has(String(r.username || "").trim().toLowerCase())
        )
        .map((r) => r.token);

      if (tokens.length > 0) {
        const pushRes = await firebaseAdmin.messaging().sendEachForMulticast({
          notification: {
            title: pushTitle,
            body: pushBody,
          },
          tokens,
          webpush: {
            fcmOptions: {
              link,
            },
          },
        });
        pushSent = pushRes.successCount > 0;
      }
    } catch (pushErr) {
      console.warn("[TaRosterService] Push notification failed:", pushErr.message);
    }
  }

  return { emailSent, pushSent };
}

async function notifyAdminsOnCancel({ record, requester, reason, weekLocked, remainingCount }) {
  try {
    if (getSettings()?.rosterAlertsEnabled === false) {
      return { emailSent: false, pushSent: false, skipped: true };
    }
    const { adminEmails, adminUsernames } = await getAdminRecipients();

    const dt = parseYMD(record.date);
    const dayLabel = dt ? DAY_LABELS[dt.getDay()] || "" : "";
    const dateVN = record.date ? record.date.split("-").reverse().join("/") : "";
    const slotInfo = ROSTER_SLOTS_MAP[record.slotId] || { label: record.slotId };
    const taName = record.fullName || requester?.fullName || record.username;
    const timeCancelVN = formatTimestampVN(new Date());
    const weekStart = record.weekStart || (dt ? getMondayYMD(record.date) : "");
    const rosterLink = getClientRosterLink(weekStart);

    const weekStatusLabel = weekLocked ? "Đã chốt" : "Chưa chốt";
    const reasonText = reason || "Không ghi lý do";
    const subject = `[EduTrack] Trợ giảng ${taName} hủy ca trực ${dayLabel} (${dateVN})`;

    const textBody = [
      `Trợ giảng ${taName} (@${record.username}) vừa hủy ca trực.`,
      `- Ngày trực: ${dayLabel}, ${dateVN}`,
      `- Ca trực: ${slotInfo.label}`,
      `- Trạng thái tuần: ${weekStatusLabel}`,
      `- Nhân sự còn lại trong ca: ${remainingCount}/${MAX_TA_PER_SLOT}`,
      `- Lý do hủy: ${reasonText}`,
      `- Thời điểm hủy: ${timeCancelVN}`,
      `- Xem lịch tuần: ${rosterLink}`,
    ].join("\n");

    const htmlBody = `
      <div style="font-family: Arial, sans-serif; background: #f3f6fa; padding: 24px;">
        <div style="max-width: 520px; margin: auto; background: #ffffff; border-radius: 12px; border: 1px solid #e2e8f0; padding: 24px;">
          <h2 style="color: #0284c7; margin: 0 0 12px; font-size: 18px;">Thông báo hủy ca trực trợ giảng</h2>
          <p style="font-size: 14px; color: #334155; margin: 0 0 16px;">
            Trợ giảng <b>${escapeHtml(taName)}</b> (<code>@${escapeHtml(record.username)}</code>) vừa hủy ca trực để Admin kịp thời sắp xếp nhân sự thay thế.
          </p>
          <table style="width: 100%; border-collapse: collapse; font-size: 14px; margin-bottom: 16px;">
            <tr>
              <td style="padding: 8px 0; color: #64748b; width: 42%; border-bottom: 1px solid #f1f5f9;">Ngày trực</td>
              <td style="padding: 8px 0; font-weight: bold; color: #0f172a; border-bottom: 1px solid #f1f5f9;">${escapeHtml(dayLabel)}, ${escapeHtml(dateVN)}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #64748b; border-bottom: 1px solid #f1f5f9;">Ca trực</td>
              <td style="padding: 8px 0; font-weight: bold; color: #0f172a; border-bottom: 1px solid #f1f5f9;">${escapeHtml(slotInfo.label)}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #64748b; border-bottom: 1px solid #f1f5f9;">Trạng thái tuần</td>
              <td style="padding: 8px 0; font-weight: bold; color: ${weekLocked ? "#d97706" : "#059669"}; border-bottom: 1px solid #f1f5f9;">${escapeHtml(weekStatusLabel)}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #64748b; border-bottom: 1px solid #f1f5f9;">Còn lại trong ca</td>
              <td style="padding: 8px 0; font-weight: bold; color: #0f172a; border-bottom: 1px solid #f1f5f9;">${remainingCount}/${MAX_TA_PER_SLOT} trợ giảng</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #64748b; border-bottom: 1px solid #f1f5f9;">Lý do hủy</td>
              <td style="padding: 8px 0; color: #0f172a; border-bottom: 1px solid #f1f5f9;">${escapeHtml(reasonText)}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #64748b;">Thời điểm hủy</td>
              <td style="padding: 8px 0; color: #0f172a;">${escapeHtml(timeCancelVN)}</td>
            </tr>
          </table>
          <a href="${escapeHtml(rosterLink)}" style="display: inline-block; background: #0284c7; color: #ffffff; text-decoration: none; font-weight: bold; font-size: 14px; padding: 10px 18px; border-radius: 8px;">
            Mở lịch tuần để điều phối
          </a>
          <p style="font-size: 12px; color: #94a3b8; margin-top: 20px;">— Hệ thống EduTrack</p>
        </div>
      </div>
    `;

    return await sendAdminAlerts({
      adminEmails,
      adminUsernames,
      subject,
      textBody,
      htmlBody,
      pushTitle: "Trợ giảng hủy ca trực",
      pushBody: `${taName} vừa hủy ${slotInfo.label} ngày ${dayLabel} ${dateVN}.`,
      link: rosterLink,
    });
  } catch (err) {
    console.warn("[TaRosterService] notifyAdminsOnCancel error:", err.message);
    return { emailSent: false, pushSent: false };
  }
}

export async function checkAndNotifyEmptyTodayShifts(dateOverride = null) {
  if (getSettings()?.rosterAlertsEnabled === false) {
    console.log("[CRON][TA-ROSTER] Bỏ qua cảnh báo thiếu trợ giảng vì Admin đã tắt nhận thông báo.");
    return { skipped: true, reason: "alerts_disabled", emailSent: false, pushSent: false };
  }

  await initSheetsIfNeeded();
  const targetDate = dateOverride ? String(dateOverride).trim() : getTodayVNString();
  const dt = parseYMD(targetDate);
  if (!dt) return { skipped: true, reason: "invalid_date" };

  const dow = dt.getDay();
  if (dow < 1 || dow > 5) {
    return { skipped: true, reason: "weekend", date: targetDate };
  }

  const rawRoster = await getSheetData(ROSTER_SHEET, { bypassCache: true }).catch((err) => {
    console.warn("[TaRosterService] Error reading TARoster in daily check:", err.message);
    return [];
  });

  const todayRows = rawRoster
    .filter((item) => item && item.id && String(item.date || "").trim() === targetDate)
    .map(normalizeAssignmentRow);

  const allSlots = Object.values(ROSTER_SLOTS_MAP);
  const slotSummaries = allSlots.map((slot) => {
    const assigned = todayRows.filter((r) => r.slotId === slot.id);
    return { slot, assigned };
  });

  const emptySlots = slotSummaries.filter((s) => s.assigned.length === 0).map((s) => s.slot);
  if (emptySlots.length === 0) {
    console.log(`[CRON][TA-ROSTER] Ngày ${targetDate} cả 2 ca tối đã có trợ giảng trực.`);
    return { date: targetDate, emptySlots: [], emailSent: false, pushSent: false };
  }

  const { adminEmails, adminUsernames } = await getAdminRecipients();
  const dayLabel = DAY_LABELS[dow] || "";
  const dateVN = targetDate.split("-").reverse().join("/");
  const weekStart = getMondayYMD(targetDate);
  const rosterLink = getClientRosterLink(weekStart);
  const missingNames = emptySlots.map((s) => s.label).join(" và ");

  const subject = `[EduTrack] Cảnh báo chưa có trợ giảng trực hôm nay - ${dayLabel} (${dateVN})`;

  const textLines = [
    `Cảnh báo lịch trực tối hôm nay (${dayLabel}, ${dateVN}) đang bị trống trợ giảng:`,
    ...slotSummaries.map(({ slot, assigned }) =>
      assigned.length === 0
        ? `- ${slot.label}: CHƯA CÓ TRỢ GIẢNG (0/${MAX_TA_PER_SLOT})`
        : `- ${slot.label}: ${assigned.map((a) => a.fullName || a.username).join(", ")} (${assigned.length}/${MAX_TA_PER_SLOT})`
    ),
    `- Mở lịch tuần để xếp người: ${rosterLink}`,
  ];
  const textBody = textLines.join("\n");

  const tableRowsHtml = slotSummaries
    .map(({ slot, assigned }) => {
      const isEmpty = assigned.length === 0;
      const statusText = isEmpty
        ? `Chưa có trợ giảng (0/${MAX_TA_PER_SLOT})`
        : `${assigned.map((a) => escapeHtml(a.fullName || a.username)).join(", ")} (${assigned.length}/${MAX_TA_PER_SLOT})`;
      return `
        <tr>
          <td style="padding: 8px 0; color: #334155; font-weight: bold; border-bottom: 1px solid #f1f5f9;">${escapeHtml(slot.label)}</td>
          <td style="padding: 8px 0; font-weight: bold; color: ${isEmpty ? "#dc2626" : "#059669"}; border-bottom: 1px solid #f1f5f9;">${statusText}</td>
        </tr>
      `;
    })
    .join("");

  const htmlBody = `
    <div style="font-family: Arial, sans-serif; background: #f3f6fa; padding: 24px;">
      <div style="max-width: 520px; margin: auto; background: #ffffff; border-radius: 12px; border: 1px solid #e2e8f0; padding: 24px;">
        <h2 style="color: #d97706; margin: 0 0 12px; font-size: 18px;">Cảnh báo ca trực hôm nay chưa có trợ giảng</h2>
        <p style="font-size: 14px; color: #334155; margin: 0 0 16px;">
          Kiểm tra lịch trực tối <b>${escapeHtml(dayLabel)}, ${escapeHtml(dateVN)}</b> phát hiện có ca đang trống trợ giảng:
        </p>
        <table style="width: 100%; border-collapse: collapse; font-size: 14px; margin-bottom: 18px;">
          ${tableRowsHtml}
        </table>
        <a href="${escapeHtml(rosterLink)}" style="display: inline-block; background: #0284c7; color: #ffffff; text-decoration: none; font-weight: bold; font-size: 14px; padding: 10px 18px; border-radius: 8px;">
          Mở lịch tuần để phân công ngay
        </a>
        <p style="font-size: 12px; color: #94a3b8; margin-top: 20px;">— Hệ thống EduTrack (Nhắc tự động 08:00 sáng)</p>
      </div>
    </div>
  `;

  const notifyResult = await sendAdminAlerts({
    adminEmails,
    adminUsernames,
    subject,
    textBody,
    htmlBody,
    pushTitle: "Cảnh báo thiếu trợ giảng hôm nay",
    pushBody: `${dayLabel} (${dateVN}) chưa có trợ giảng cho ${missingNames}.`,
    link: rosterLink,
  });

  console.log(
    `[CRON][TA-ROSTER] Đã cảnh báo thiếu trợ giảng ngày ${targetDate} (${emptySlots.map((s) => s.id).join(", ")}) — Email: ${notifyResult.emailSent}, Push: ${notifyResult.pushSent}`
  );

  return {
    date: targetDate,
    emptySlots: emptySlots.map((s) => s.id),
    ...notifyResult,
  };
}

export async function getWeekRoster(weekQuery) {
  await initSheetsIfNeeded();
  const baseDate = weekQuery ? String(weekQuery).trim() : getTodayVNString();
  const weekStart = getMondayYMD(baseDate);
  const weekEnd = addDaysYMD(weekStart, 4);

  const [rawAssignments, rawWeeks] = await Promise.all([
    getSheetData(ROSTER_SHEET).catch((err) => {
      console.warn("[TaRosterService] Error reading TARoster:", err.message);
      return [];
    }),
    getSheetData(WEEKS_SHEET).catch((err) => {
      console.warn("[TaRosterService] Error reading TARosterWeeks:", err.message);
      return [];
    }),
  ]);

  const assignments = rawAssignments
    .filter((item) => {
      if (!item || !item.id) return false;
      const itemDate = String(item.date || "").trim();
      const itemWeekStart = String(item.weekStart || "").trim();
      return (
        itemWeekStart === weekStart ||
        (itemDate >= weekStart && itemDate <= weekEnd)
      );
    })
    .map(normalizeAssignmentRow);

  const foundWeek = rawWeeks.find(
    (w) => String(w.weekStart || "").trim() === weekStart
  );
  const weekMeta = normalizeWeekMetaRow(foundWeek, weekStart);

  return {
    weekStart,
    weekEnd,
    maxPerSlot: MAX_TA_PER_SLOT,
    weekMeta,
    assignments,
  };
}

export async function getMonthRoster(monthQuery) {
  await initSheetsIfNeeded();
  const monthStr = String(monthQuery || "").trim();
  if (!/^\d{4}-\d{2}$/.test(monthStr)) {
    throw createHttpError(400, "Định dạng tháng không hợp lệ (cần YYYY-MM)");
  }
  const [y, m] = monthStr.split("-").map(Number);
  if (m < 1 || m > 12) {
    throw createHttpError(400, "Tháng không hợp lệ (cần từ 01 đến 12)");
  }

  const firstDay = formatYMD(new Date(y, m - 1, 1));
  const lastDay = formatYMD(new Date(y, m, 0));
  const rangeStart = getMondayYMD(firstDay);
  const lastMonday = getMondayYMD(lastDay);
  const rangeEnd = addDaysYMD(lastMonday, 6);

  const [rawAssignments, rawWeeks] = await Promise.all([
    getSheetData(ROSTER_SHEET).catch((err) => {
      console.warn("[TaRosterService] Error reading TARoster:", err.message);
      return [];
    }),
    getSheetData(WEEKS_SHEET).catch((err) => {
      console.warn("[TaRosterService] Error reading TARosterWeeks:", err.message);
      return [];
    }),
  ]);

  const assignments = rawAssignments
    .filter((item) => {
      if (!item || !item.id) return false;
      const itemDate = String(item.date || "").trim();
      return itemDate >= rangeStart && itemDate <= rangeEnd;
    })
    .map(normalizeAssignmentRow);

  const weeksMeta = {};
  let cursor = rangeStart;
  while (cursor <= lastMonday) {
    const foundWeek = rawWeeks.find(
      (w) => String(w.weekStart || "").trim() === cursor
    );
    weeksMeta[cursor] = normalizeWeekMetaRow(foundWeek, cursor);
    cursor = addDaysYMD(cursor, 7);
  }

  return {
    month: monthStr,
    rangeStart,
    rangeEnd,
    maxPerSlot: MAX_TA_PER_SLOT,
    weeksMeta,
    assignments,
  };
}

export async function addRosterAssignment(
  { date, slotId, targetUsername },
  requesterUsername
) {
  await initSheetsIfNeeded();
  const requester = await resolveRequester(requesterUsername);

  const cleanDate = String(date || "").trim();
  const cleanSlotId = String(slotId || "").trim();
  validateWeekdayDate(cleanDate);

  if (!ROSTER_SLOTS_MAP[cleanSlotId]) {
    throw createHttpError(400, "Mã ca trực không hợp lệ");
  }

  const weekStart = getMondayYMD(cleanDate);

  const [rawWeeks, rawRoster] = await Promise.all([
    getSheetData(WEEKS_SHEET, { bypassCache: true }),
    getSheetData(ROSTER_SHEET, { bypassCache: true }),
  ]);

  const weekRow = rawWeeks.find(
    (w) => String(w.weekStart || "").trim() === weekStart
  );
  const weekMeta = normalizeWeekMetaRow(weekRow, weekStart);

  if (!requester.isAdmin && weekMeta.locked) {
    throw createHttpError(
      403,
      "Lịch tuần này đã được Admin chốt, bạn không thể tự đăng ký thêm"
    );
  }

  let assignee = requester;
  const requestedTarget = String(targetUsername || "").trim();
  if (!requester.isAdmin) {
    if (
      requestedTarget &&
      requestedTarget.toLowerCase() !== requester.username.toLowerCase()
    ) {
      throw createHttpError(403, "Bạn chỉ có thể tự đăng ký ca cho chính mình");
    }
  } else if (requestedTarget) {
    const foundTarget = findAccountByUsername(requester.accounts, requestedTarget);
    if (!foundTarget) {
      throw createHttpError(404, "Không tìm thấy tài khoản trợ giảng");
    }
    assignee = foundTarget;
  }

  const slotRows = rawRoster.filter(
    (r) =>
      r.id &&
      String(r.date || "").trim() === cleanDate &&
      String(r.slotId || "").trim() === cleanSlotId
  );

  const alreadyInSlot = slotRows.some(
    (r) =>
      String(r.username || "").trim().toLowerCase() ===
      assignee.username.toLowerCase()
  );
  if (alreadyInSlot) {
    throw createHttpError(409, "Trợ giảng này đã được xếp vào ca trực này rồi");
  }

  if (slotRows.length >= MAX_TA_PER_SLOT) {
    throw createHttpError(
      409,
      `Ca trực này đã đủ tối đa ${MAX_TA_PER_SLOT} trợ giảng`
    );
  }

  const now = new Date().toISOString();
  const isSelf =
    assignee.username.toLowerCase() === requester.username.toLowerCase();
  const newRecord = {
    id: `tar_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    weekStart,
    date: cleanDate,
    slotId: cleanSlotId,
    username: assignee.username,
    fullName: assignee.fullName || assignee.username,
    source: requester.isAdmin && !isSelf ? "admin" : "self",
    createdBy: requester.username,
    updatedBy: requester.username,
    createdAt: now,
    updatedAt: now,
  };

  const headers = await getSheetHeaders(ROSTER_SHEET, ROSTER_HEADERS);
  const rowValues = headers.map((h) =>
    newRecord[h] !== undefined ? String(newRecord[h]) : ""
  );
  await appendSheetRows(ROSTER_SHEET, [rowValues]);

  return newRecord;
}

export async function replaceRosterAssignment(
  id,
  { targetUsername },
  requesterUsername
) {
  await initSheetsIfNeeded();
  const requester = await resolveRequester(requesterUsername);
  if (!requester.isAdmin) {
    throw createHttpError(403, "Chỉ Quản trị viên (Admin) mới có quyền đổi người trực");
  }

  const cleanTarget = String(targetUsername || "").trim();
  if (!cleanTarget) {
    throw createHttpError(400, "Vui lòng chọn trợ giảng thay thế");
  }

  const assignee = findAccountByUsername(requester.accounts, cleanTarget);
  if (!assignee) {
    throw createHttpError(404, "Không tìm thấy tài khoản trợ giảng");
  }

  const rawRoster = await getSheetData(ROSTER_SHEET, { bypassCache: true });
  const rowIndex = rawRoster.findIndex(
    (item) => String(item.id || "").trim() === String(id || "").trim()
  );
  if (rowIndex === -1) {
    throw createHttpError(404, "Không tìm thấy ca trực cần chỉnh sửa");
  }

  const current = rawRoster[rowIndex];
  const duplicateInSlot = rawRoster.some(
    (item) =>
      item.id &&
      String(item.id).trim() !== String(id).trim() &&
      String(item.date || "").trim() === String(current.date || "").trim() &&
      String(item.slotId || "").trim() === String(current.slotId || "").trim() &&
      String(item.username || "").trim().toLowerCase() ===
        assignee.username.toLowerCase()
  );

  if (duplicateInSlot) {
    throw createHttpError(409, "Trợ giảng được chọn đã có trong ca này");
  }

  const now = new Date().toISOString();
  const updatedRecord = {
    ...normalizeAssignmentRow(current),
    username: assignee.username,
    fullName: assignee.fullName || assignee.username,
    source: "admin",
    updatedBy: requester.username,
    updatedAt: now,
  };

  const headers = await getSheetHeaders(ROSTER_SHEET, ROSTER_HEADERS);
  const rowValues = headers.map((h) =>
    updatedRecord[h] !== undefined ? String(updatedRecord[h]) : ""
  );
  await updateSheetRow(ROSTER_SHEET, rowIndex, rowValues);

  return updatedRecord;
}

export async function removeRosterAssignment(
  id,
  { reason = "" } = {},
  requesterUsername
) {
  await initSheetsIfNeeded();
  const requester = await resolveRequester(requesterUsername);

  const rawRoster = await getSheetData(ROSTER_SHEET, { bypassCache: true });
  const rowIndex = rawRoster.findIndex(
    (item) => String(item.id || "").trim() === String(id || "").trim()
  );
  if (rowIndex === -1) {
    throw createHttpError(404, "Không tìm thấy ca trực cần hủy");
  }

  const record = normalizeAssignmentRow(rawRoster[rowIndex]);
  if (
    !requester.isAdmin &&
    record.username.toLowerCase() !== requester.username.toLowerCase()
  ) {
    throw createHttpError(403, "Bạn chỉ có thể hủy ca trực của chính mình");
  }

  const remainingCount = rawRoster.filter(
    (item) =>
      item.id &&
      String(item.id).trim() !== record.id &&
      String(item.date || "").trim() === record.date &&
      String(item.slotId || "").trim() === record.slotId
  ).length;

  await deleteSheetRow(ROSTER_SHEET, rowIndex);

  if (!requester.isAdmin) {
    const rawWeeks = await getSheetData(WEEKS_SHEET, { bypassCache: true }).catch(
      () => []
    );
    const weekRow = rawWeeks.find(
      (w) => String(w.weekStart || "").trim() === record.weekStart
    );
    const weekLocked =
      String(weekRow?.locked || "").trim().toLowerCase() === "true";

    const notifyResult = await notifyAdminsOnCancel({
      record,
      requester,
      reason: String(reason || "").trim(),
      weekLocked,
      remainingCount,
    });

    return {
      success: true,
      cancelled: record,
      adminNotified: notifyResult.emailSent,
      pushNotified: notifyResult.pushSent,
    };
  }

  return {
    success: true,
    cancelled: record,
    adminNotified: false,
    pushNotified: false,
  };
}

export async function copyPreviousWeekRoster(
  { targetWeekStart, sourceWeekStart, scope } = {},
  requesterUsername
) {
  await initSheetsIfNeeded();
  const requester = await resolveRequester(requesterUsername);

  const effectiveScope =
    scope !== undefined && scope !== null && String(scope).trim() !== ""
      ? String(scope).trim().toLowerCase() === "all"
        ? "all"
        : "self"
      : requester.isAdmin
      ? "all"
      : "self";

  if (effectiveScope === "all" && !requester.isAdmin) {
    throw createHttpError(
      403,
      "Chỉ Quản trị viên (Admin) mới có quyền sao chép lịch của cả đội"
    );
  }

  const targetMonday = getMondayYMD(
    targetWeekStart ? String(targetWeekStart).trim() : getTodayVNString()
  );
  const sourceMonday = sourceWeekStart
    ? getMondayYMD(String(sourceWeekStart).trim())
    : addDaysYMD(targetMonday, -7);

  if (targetMonday === sourceMonday) {
    throw createHttpError(400, "Tuần nguồn và tuần đích không được trùng nhau");
  }

  const sourceFriday = addDaysYMD(sourceMonday, 4);
  const targetFriday = addDaysYMD(targetMonday, 4);

  const [rawWeeks, rawRoster] = await Promise.all([
    getSheetData(WEEKS_SHEET, { bypassCache: true }),
    getSheetData(ROSTER_SHEET, { bypassCache: true }),
  ]);

  const targetWeekRow = rawWeeks.find(
    (w) => String(w.weekStart || "").trim() === targetMonday
  );
  const targetWeekMeta = normalizeWeekMetaRow(targetWeekRow, targetMonday);

  if (!requester.isAdmin && targetWeekMeta.locked) {
    throw createHttpError(
      403,
      "Tuần này đã được Admin chốt, không thể sao chép lịch"
    );
  }

  const accountMap = new Map();
  for (const acc of requester.accounts) {
    const normalized = normalizeUser(acc);
    if (normalized?.username) {
      accountMap.set(normalized.username.toLowerCase(), normalized);
    }
  }

  const sourceRows = rawRoster
    .filter((item) => {
      if (!item || !item.id) return false;
      const d = String(item.date || "").trim();
      const ws = String(item.weekStart || "").trim();
      return ws === sourceMonday || (d >= sourceMonday && d <= sourceFriday);
    })
    .map(normalizeAssignmentRow)
    .filter((item) => {
      const unameLower = item.username.toLowerCase();
      if (effectiveScope === "self") {
        return unameLower === requester.username.toLowerCase();
      }
      return accountMap.has(unameLower);
    });

  if (sourceRows.length === 0) {
    return {
      scope: effectiveScope,
      copiedCount: 0,
      skippedDuplicate: 0,
      skippedFull: 0,
      sourceWeekStart: sourceMonday,
      targetWeekStart: targetMonday,
      created: [],
    };
  }

  const targetRows = rawRoster
    .filter((item) => {
      if (!item || !item.id) return false;
      const d = String(item.date || "").trim();
      const ws = String(item.weekStart || "").trim();
      return ws === targetMonday || (d >= targetMonday && d <= targetFriday);
    })
    .map(normalizeAssignmentRow);

  const slotMap = new Map();
  for (const row of targetRows) {
    const key = `${row.date}__${row.slotId}`;
    if (!slotMap.has(key)) slotMap.set(key, []);
    slotMap.get(key).push(row.username.toLowerCase());
  }

  const headers = await getSheetHeaders(ROSTER_SHEET, ROSTER_HEADERS);
  const now = new Date().toISOString();
  const created = [];
  const rowsToAppend = [];
  let skippedDuplicate = 0;
  let skippedFull = 0;

  for (let i = 0; i < sourceRows.length; i++) {
    const src = sourceRows[i];
    const offset = diffDaysYMD(sourceMonday, src.date);
    if (Number.isNaN(offset) || offset < 0 || offset > 4) continue;
    if (!ROSTER_SLOTS_MAP[src.slotId]) continue;

    const targetDate = addDaysYMD(targetMonday, offset);
    const key = `${targetDate}__${src.slotId}`;
    if (!slotMap.has(key)) slotMap.set(key, []);
    const slotUsers = slotMap.get(key);

    const unameLower = src.username.toLowerCase();
    if (slotUsers.includes(unameLower)) {
      skippedDuplicate++;
      continue;
    }

    if (slotUsers.length >= MAX_TA_PER_SLOT) {
      skippedFull++;
      continue;
    }

    const acc = accountMap.get(unameLower);
    const actualUsername = acc?.username || src.username;
    const actualFullName = acc?.fullName || src.fullName || actualUsername;
    const isSelf = unameLower === requester.username.toLowerCase();

    const newRecord = {
      id: `tar_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`,
      weekStart: targetMonday,
      date: targetDate,
      slotId: src.slotId,
      username: actualUsername,
      fullName: actualFullName,
      source: requester.isAdmin && !isSelf ? "admin" : "self",
      createdBy: requester.username,
      updatedBy: requester.username,
      createdAt: now,
      updatedAt: now,
    };

    slotUsers.push(unameLower);
    created.push(newRecord);
    rowsToAppend.push(
      headers.map((h) =>
        newRecord[h] !== undefined ? String(newRecord[h]) : ""
      )
    );
  }

  if (rowsToAppend.length > 0) {
    await appendSheetRows(ROSTER_SHEET, rowsToAppend);
  }

  return {
    scope: effectiveScope,
    copiedCount: created.length,
    skippedDuplicate,
    skippedFull,
    sourceWeekStart: sourceMonday,
    targetWeekStart: targetMonday,
    created,
  };
}

export async function setWeekLock({ weekStart, locked }, requesterUsername) {
  await initSheetsIfNeeded();
  const requester = await resolveRequester(requesterUsername);
  if (!requester.isAdmin) {
    throw createHttpError(
      403,
      "Chỉ Quản trị viên (Admin) mới có quyền chốt hoặc mở khóa lịch tuần"
    );
  }

  if (!weekStart) {
    throw createHttpError(400, "Thiếu thông tin weekStart");
  }

  const monday = getMondayYMD(String(weekStart).trim());
  const lockedBool =
    locked === true || String(locked || "").trim().toLowerCase() === "true";

  const [rawWeeks, headers] = await Promise.all([
    getSheetData(WEEKS_SHEET, { bypassCache: true }),
    getSheetHeaders(WEEKS_SHEET, WEEKS_HEADERS),
  ]);

  const now = new Date().toISOString();
  const rowIndex = rawWeeks.findIndex(
    (w) => String(w.weekStart || "").trim() === monday
  );

  const record = {
    weekStart: monday,
    locked: lockedBool ? "true" : "false",
    lockedBy: lockedBool ? requester.username : "",
    lockedAt: lockedBool ? now : "",
    updatedAt: now,
  };

  const rowValues = headers.map((h) =>
    record[h] !== undefined ? String(record[h]) : ""
  );

  if (rowIndex !== -1) {
    await updateSheetRow(WEEKS_SHEET, rowIndex, rowValues);
  } else {
    await appendSheetRows(WEEKS_SHEET, [rowValues]);
  }

  return {
    weekStart: monday,
    locked: lockedBool,
    lockedBy: record.lockedBy,
    lockedAt: record.lockedAt,
  };
}

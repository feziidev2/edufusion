export type ManualAttendanceStatus = "Present" | "Absent" | "Late" | "Approved Leave" | "Half Day";

type ManualEntryInput = {
  date: string;
  session: string;
  status: ManualAttendanceStatus;
  reason: string;
  checkInAt: string;
  checkOutAt: string;
  breakTime: string;
};

export function validateManualEntry(input: ManualEntryInput): { error: string | null; lateMinutes: number; workedMinutes: number } {
  const { date, session, status, reason, checkInAt, checkOutAt, breakTime } = input;
  const invalid = (error: string) => ({ error, lateMinutes: 0, workedMinutes: 0 });
  const validDateTime = (value: string) => /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/.test(value) &&
    !Number.isNaN(Date.parse(`${value}:00Z`)) && new Date(`${value}:00Z`).toISOString().slice(0, 16) === value;
  const toMinutes = (value: string) => Date.parse(`${value}:00Z`) / 60000;

  if (reason.trim().length < 5 || reason.trim().length > 500) return invalid("Enter a reason of 5 to 500 characters.");
  if (breakTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(breakTime))
    return invalid("Select a valid break time.");
  if (["Absent", "Approved Leave"].includes(status)) {
    if (checkInAt || checkOutAt || breakTime) return invalid("Absent and approved leave must not have check-in, check-out or break time.");
    return { error: null, lateMinutes: 0, workedMinutes: 0 };
  }
  if (!checkInAt) return invalid("Select a check-in date and time before saving.");
  if (!validDateTime(checkInAt) || !checkInAt.startsWith(`${date}T`))
    return invalid("Check-in must use the attendance date shown at the top of this form.");
  if (checkOutAt && !validDateTime(checkOutAt)) return invalid("Select a valid check-out date and time.");
  if (checkOutAt) {
    const duration = toMinutes(checkOutAt) - toMinutes(checkInAt);
    if (duration <= 0 || duration > 1440) return invalid("Check-out must be after check-in and within 24 hours.");
  }
  const shiftStart = session === "Morning" ? 8 * 60 : 9 * 60;
  const checkInMinutes = Number(checkInAt.slice(11, 13)) * 60 + Number(checkInAt.slice(14, 16));
  return {
    error: null,
    lateMinutes: Math.max(0, checkInMinutes - shiftStart - 10),
    workedMinutes: checkOutAt ? toMinutes(checkOutAt) - toMinutes(checkInAt) : 0,
  };
}

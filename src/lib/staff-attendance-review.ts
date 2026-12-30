type ExceptionType = "Normal" | "Missing punch — pending" | "Approved missing punch" | "Field duty" | "Approved leave";
export type ManualStatus = "Present" | "Absent" | "Late" | "Half Day" | "Approved Leave" | "Field Duty";
export type StaffRow = { id: string; name: string; department: string; role: string; checkIn: string; checkOut: string; breakMinutes: number; exception: ExceptionType; note: string; scanCount: number; scanSource?: string; manualStatus: ManualStatus | null; manualReason: string | null; canMark: boolean; staffId?: number; campus?: string; shift?: string; finalizedAt?: string | null; approvedAt?: string | null; approvedBy?: string | null };
type Calculated = { status: string; worked: string; workedMinutes: number; lateMinutes: number; overtimeMinutes: number; needsReview: boolean; tone: string };

const schoolToday = () => new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Karachi", year: "numeric", month: "2-digit", day: "2-digit",
}).format(new Date());

const toMinutes = (time: string) => { if (!time) return 0; const [hours, minutes, seconds = 0] = time.split(":").map(Number); return hours * 60 + minutes + seconds / 60; };
const formatMinutes = (minutes: number) => `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;

export function calculate(row: StaffRow, shift: string, date: string): Calculated {
  const policy = shift === "Afternoon (12:00 - 20:00)" ? { start: 720, end: 1200 } : { start: 480, end: 960 };
  if (row.manualStatus) {
    const workedMinutes = row.checkIn && row.checkOut ? Math.max(0, Math.floor(toMinutes(row.checkOut) - toMinutes(row.checkIn) - row.breakMinutes)) : 0;
    const lateMinutes = row.checkIn ? Math.max(0, Math.floor(toMinutes(row.checkIn) - (policy.start + 10))) : 0;
    return { status: row.manualStatus, worked: row.checkIn ? row.checkOut ? formatMinutes(workedMinutes) : "Pending" : "—",
      workedMinutes, lateMinutes, overtimeMinutes: Math.max(0, workedMinutes - 510), needsReview: ["Present", "Late", "Half Day"].includes(row.manualStatus) && (!row.checkIn || !row.checkOut),
      tone: row.manualStatus === "Approved Leave" ? "leave" : row.manualStatus === "Absent" ? "review" : row.manualStatus === "Half Day" ? "half-day" : row.manualStatus === "Late" ? "late" : "present" };
  }
  if (row.exception === "Approved leave") return { status: "Approved Leave", worked: "—", workedMinutes: 0, lateMinutes: 0, overtimeMinutes: 0, needsReview: false, tone: "leave" };
  if (!row.checkIn) return { status: "Unmarked", worked: "—", workedMinutes: 0, lateMinutes: 0, overtimeMinutes: 0, needsReview: true, tone: "unmarked" };
  if (!row.checkOut) {
    if (row.exception === "Approved missing punch") return { status: "Present · Punch Approved", worked: "Pending", workedMinutes: 0, lateMinutes: Math.max(0, toMinutes(row.checkIn) - (policy.start + 10)), overtimeMinutes: 0, needsReview: false, tone: "present" };
    if (date === schoolToday()) return { status: "Checked In · Checkout Pending", worked: "Pending", workedMinutes: 0, lateMinutes: Math.max(0, Math.floor(toMinutes(row.checkIn) - (policy.start + 10))), overtimeMinutes: 0, needsReview: true, tone: "present" };
    return { status: "Missing Checkout", worked: "Not calculated", workedMinutes: 0, lateMinutes: 0, overtimeMinutes: 0, needsReview: true, tone: "review" };
  }
  const workedMinutes = Math.max(0, Math.floor(toMinutes(row.checkOut) - toMinutes(row.checkIn) - row.breakMinutes));
  const lateMinutes = Math.max(0, Math.floor(toMinutes(row.checkIn) - (policy.start + 10)));
  const overtimeMinutes = Math.max(0, workedMinutes - 510);
  if (row.exception === "Field duty") return { status: "Field Duty", worked: formatMinutes(workedMinutes), workedMinutes, lateMinutes, overtimeMinutes, needsReview: false, tone: "field" };
  if (workedMinutes < 240) return { status: "Half Day", worked: formatMinutes(workedMinutes), workedMinutes, lateMinutes, overtimeMinutes: 0, needsReview: false, tone: "half-day" };
  if (lateMinutes > 0) return { status: "Late", worked: formatMinutes(workedMinutes), workedMinutes, lateMinutes, overtimeMinutes, needsReview: false, tone: "late" };
  return { status: "Present", worked: formatMinutes(workedMinutes), workedMinutes, lateMinutes, overtimeMinutes, needsReview: false, tone: "present" };
}


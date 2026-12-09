export function isOldEnough(value: string, now = new Date()): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const birth = new Date(`${value}T00:00:00Z`)
  if (Number.isNaN(birth.getTime()) || birth.toISOString().slice(0, 10) !== value) return false
  const marchBirthday = birth.getUTCMonth() === 1 && birth.getUTCDate() === 29 && !isLeapYear(now.getUTCFullYear())
  const birthday = new Date(Date.UTC(now.getUTCFullYear(), marchBirthday ? 2 : birth.getUTCMonth(), marchBirthday ? 1 : birth.getUTCDate()))
  let age = now.getUTCFullYear() - birth.getUTCFullYear()
  if (now.getTime() < birthday.getTime()) age -= 1
  return age >= 16
}
function isLeapYear(year: number) { return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) }

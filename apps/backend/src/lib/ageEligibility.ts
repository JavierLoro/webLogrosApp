import { AppError } from "../errors/AppError"

export const AGE_POLICY_VERSION = "16-v1"

// 📚 La fecha se convierte a UTC y se valida por componentes para que JavaScript no
//    normalice silenciosamente días imposibles antes de comprobar la edad.
export function assertEligibleBirthDate(value: string, now = new Date()): void {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) throw new AppError(400, "La fecha de nacimiento no es válida")
  const [, y, m, d] = match
  const year = Number(y), month = Number(m), day = Number(d)
  const parsed = new Date(Date.UTC(year, month - 1, day))
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day || parsed > now) {
    throw new AppError(400, "La fecha de nacimiento no es válida")
  }
  const todayYear = now.getUTCFullYear()
  const birthdayMonth = month === 2 && day === 29 && !isLeapYear(todayYear) ? 2 : month - 1
  const birthdayDay = month === 2 && day === 29 && !isLeapYear(todayYear) ? 1 : day
  let age = todayYear - year
  const hadBirthday = now.getUTCMonth() > birthdayMonth || (now.getUTCMonth() === birthdayMonth && now.getUTCDate() >= birthdayDay)
  if (!hadBirthday) age -= 1
  if (age < 16) throw new AppError(403, "Debes tener al menos 16 años", "AGE_MINIMUM_NOT_MET")
}

function isLeapYear(year: number) { return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) }

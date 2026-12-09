import prisma from "./prisma"
import { AppError } from "../errors/AppError"

// 📚 Consultar el catálogo evita confiar en identificadores enviados por el navegador.
export async function requireCommunitySport(id: string) {
  const deporte = await prisma.communitySport.findUnique({ where: { id } })
  if (!deporte) throw new AppError(400, "Deporte no válido")
  return deporte
}

export type WorkspaceSection = { title: string; description: string; primaryHeading: boolean }

const sections: Record<string, [string, string]> = {
  "": ["Dashboard", "Actividad, logros y participación del equipo."],
  logros: ["Logros del equipo", "Consulta el catálogo y el progreso de los jugadores."],
  ranking: ["Ranking del equipo", "Clasificación por puntos y temporada."],
  jugadores: ["Jugadores", "Miembros del equipo, perfiles y estadísticas."],
  solicitudes: ["Mis solicitudes", "Consulta tus solicitudes, propuestas y borradores."],
  admin: ["Administración", "Gestiona los jugadores, logros y temporadas del equipo."],
  "admin/jugadores": ["Gestión de jugadores", "Administra los miembros y sus permisos."],
  "admin/logros": ["Gestión de logros", "Publica logros y gestiona las concesiones a jugadores."],
  "admin/invitaciones": ["Invitaciones del equipo", "Invita jugadores y revisa los enlaces de acceso."],
  "admin/solicitudes": ["Solicitudes de obtención", "Revisa las solicitudes de logros de los jugadores."],
  "admin/propuestas": ["Propuestas de nuevos logros", "Revisa las propuestas para ampliar el catálogo."],
  "admin/estadisticas": ["Estadísticas", "Define métricas y actualiza los valores de los jugadores."],
  "admin/temporadas": ["Temporadas", "Organiza los periodos y consulta sus resultados."],
}

export function workspaceSection(pathname: string, selectedRequest = false): WorkspaceSection {
  if (pathname === "/comunidad" || pathname.startsWith("/comunidad/")) {
    return { title: "Comunidad de logros", description: "Logros publicados por otros equipos para incorporar o adaptar al tuyo.", primaryHeading: pathname === "/comunidad" }
  }
  const parts = pathname.split("/").filter(Boolean)
  const path = parts[0] === "equipos" && parts.length >= 2 ? parts.slice(2) : []
  const key = path.join("/")
  if (key === "logros/nuevo") return { title: "Nuevo logro", description: "Define el logro, sus criterios y sus niveles de progreso.", primaryHeading: false }
  const sectionKey = path[0] === "admin" && path.length > 1 ? path.slice(0, 2).join("/") : path.slice(0, 1).join("/")
  const [title, description] = sections[sectionKey] ?? sections[""]
  return { title, description, primaryHeading: key === sectionKey && !(sectionKey === "solicitudes" && selectedRequest) }
}

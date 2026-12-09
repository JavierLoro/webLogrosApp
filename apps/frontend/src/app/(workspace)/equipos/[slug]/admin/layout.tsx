"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTeamContext } from "@/app/components/team/TeamShell";
import { useAdminPaths, quiet } from "./AdminUI";
import { useRef } from "react";
import { closeNavigationOnEscape, navigationActive, navigationGroup, navigationGroupLabel, navigationItem } from "@/app/components/team/navigation";

type NavItem = readonly [string, string];
const groups: { label: string; links: NavItem[] }[] = [
  { label: "EQUIPO", links: [["", "Resumen"], ["jugadores", "Jugadores"], ["invitaciones", "Invitaciones"]] },
  { label: "CONTENIDO", links: [["logros", "Logros"], ["solicitudes", "Solicitudes de obtención"], ["propuestas", "Propuestas"]] },
  { label: "TEMPORADAS", links: [["temporadas", "Temporadas"], ["estadisticas", "Estadísticas"]] },
] as const;
const links: NavItem[] = groups.flatMap(group => group.links);

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const { base } = useAdminPaths();
  const pathname = usePathname();
  const context = useTeamContext();
  const details = useRef<HTMLDetailsElement>(null);
  const summary = useRef<HTMLElement>(null);
  const section = links.find(([path]) => path && (pathname === `${base}/admin/${path}` || pathname.startsWith(`${base}/admin/${path}/`)));
  const renderGroups = () => groups.map(group => <div key={group.label}><p className={navigationGroupLabel}>{group.label}</p><div className={navigationGroup}>{group.links.map(([path, label]) => <Link key={path} href={`${base}/admin${path ? `/${path}` : ""}`} aria-current={active(path, pathname, base) ? "page" : undefined} className={navigationItem(active(path, pathname, base))} onClick={() => details.current?.removeAttribute("open")}>{label}</Link>)}</div></div>);
  if (context.me.role !== "TEAM_ADMIN") return <div className="p-8"><h1 className="team-display text-3xl">Acceso restringido</h1><p className="my-4">Solo los administradores del equipo pueden gestionar esta sección.</p><Link className={quiet} href={base}>Volver al equipo</Link></div>;
  return <div className="grid w-full grid-cols-1 gap-6 px-[var(--lb-page-gutter)] py-6 lg:grid-cols-[12.5rem_minmax(0,1fr)]">
    <details ref={details} onKeyDown={event => closeNavigationOnEscape(event, !!details.current?.open, () => details.current?.removeAttribute("open"), summary)} className="lg:hidden" key={pathname}><summary ref={summary} className="min-h-11 cursor-pointer rounded-md border border-[var(--team-line)] px-4 py-3 text-sm font-semibold">Secciones de administración</summary><nav aria-label="Secciones de administración" className="mt-2 space-y-6">{renderGroups()}</nav></details>
    <aside className="hidden lg:block"><nav aria-label="Secciones de administración" className="sticky top-6 space-y-6">{renderGroups()}</nav></aside>
    <div className="min-w-0 w-full max-w-[1600px]"><nav aria-label="Ruta de administración" className="mb-5 flex flex-wrap gap-2 text-sm text-[var(--team-muted)]"><Link href={base}>{context.team.nombre}</Link><span aria-hidden="true">/</span><Link href={`${base}/admin`}>Administración</Link>{section ? <><span aria-hidden="true">/</span><Link href={`${base}/admin/${section[0]}`}>{section[1]}</Link></> : null}{/\/admin\/[^/]+\/\d+$/.test(pathname) ? <><span aria-hidden="true">/</span><span>Detalle</span></> : null}</nav>{children}</div>
  </div>;
}
function active(path: string, pathname: string, base: string) { return navigationActive(pathname, `${base}/admin${path ? `/${path}` : ""}`, !path); }

import { redirect } from "next/navigation"

export default async function LogroDetallePage({ params, searchParams }: { params: Promise<{ slug: string; id: string }>; searchParams: Promise<{ compartir?: string; seasonId?: string }> }) {
  const { slug, id } = await params
  const { compartir, seasonId } = await searchParams
  const query = new URLSearchParams({ logro: id })
  if (compartir === "1") query.set("compartir", "1")
  if (seasonId) query.set("seasonId", seasonId)
  redirect(`/equipos/${encodeURIComponent(slug)}/logros?${query}`)
}

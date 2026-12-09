import type { Metadata } from "next";
import { DM_Sans, IBM_Plex_Mono, Space_Grotesk } from "next/font/google";
import localFont from "next/font/local";
import type { CSSProperties } from "react";
import "./globals.css";
import { SessionEligibilityGate } from "./components/auth/SessionEligibilityGate";
const spaceGrotesk = Space_Grotesk({ variable:"--font-space-grotesk", subsets:["latin"] });
const dmSans = DM_Sans({ variable:"--font-dm-sans", subsets:["latin"] });
const plexMono = IBM_Plex_Mono({ variable:"--font-ibm-plex-mono", subsets:["latin"], weight:["400","500","600"] });
const anybodyLatin = localFont({ src:"./fonts/anybody/latin.woff2", variable:"--font-anybody-latin", weight:"400 900", display:"swap", adjustFontFallback:false, declarations:[{ prop:"unicode-range", value:"U+??,U+131,U+152-153,U+2BB-2BC,U+2C6,U+2DA,U+2DC,U+304,U+308,U+329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD" }] });
const anybodyLatinExt = localFont({ src:"./fonts/anybody/latin-ext.woff2", variable:"--font-anybody-latin-ext", weight:"400 900", display:"swap", adjustFontFallback:false, preload:false, declarations:[{ prop:"unicode-range", value:"U+100-2BA,U+2BD-2C5,U+2C7-2CC,U+2CE-2D7,U+2DD-2FF,U+304,U+308,U+329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C4,U+2113,U+2C60-2C7F,U+A720-A7FF" }] });
const anybodyVietnamese = localFont({ src:"./fonts/anybody/vietnamese.woff2", variable:"--font-anybody-vietnamese", weight:"400 900", display:"swap", adjustFontFallback:false, preload:false, declarations:[{ prop:"unicode-range", value:"U+102-103,U+110-111,U+128-129,U+168-169,U+1A0-1A1,U+1AF-1B0,U+300-301,U+303-304,U+308-309,U+323,U+329,U+1EA0-1EF9,U+20AB" }] });
export const metadata: Metadata = { title:{ default:"LockerBoard | El catálogo de logros de tu equipo", template:"%s | LockerBoard" }, description:"Reúne los hitos de tu equipo en una sala privada con logros y puntos definidos por vosotros." };
export default function RootLayout({ children }: Readonly<{ children:React.ReactNode }>) { return <html lang="es" className={`${spaceGrotesk.variable} ${dmSans.variable} ${plexMono.variable} ${anybodyLatin.variable} ${anybodyLatinExt.variable} ${anybodyVietnamese.variable}`} style={{ "--font-anybody":"var(--font-anybody-latin), var(--font-anybody-latin-ext), var(--font-anybody-vietnamese), Arial" } as CSSProperties}><body className="min-h-screen flex flex-col"><SessionEligibilityGate>{children}</SessionEligibilityGate></body></html>; }

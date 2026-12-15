import { Hero } from "@/components/landing/hero";
import { Ticker } from "@/components/landing/ticker";
import { CgGlobalBar } from "@/components/cg-global-bar";
import {
  ClosingCta,
  Faq,
  Instructions,
  Primitives,
  Steps,
  Verify,
} from "@/components/landing/info";
import { SiteFooter } from "@/components/landing/site-footer";
import { SiteNav } from "@/components/landing/site-nav";
import { ControlTeaser } from "@/components/landing/control-teaser";
import { Safety } from "@/components/landing/safety";

export default function Page() {
  return (
    <div className="min-h-screen">
      <SiteNav />
      <main>
        <Hero />
        <Ticker />
        <CgGlobalBar />
        <Instructions />
        <Primitives />
        <Safety />
        <ControlTeaser />
        <Verify />
        <Steps />
        <Faq />
        <ClosingCta />
      </main>
      <SiteFooter />
    </div>
  );
}

import { Hero } from "@/components/landing/hero";
import { Ticker } from "@/components/landing/ticker";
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

export default function Page() {
  return (
    <div className="min-h-screen">
      <SiteNav />
      <main>
        <Hero />
        <Ticker />
        <Instructions />
        <Primitives />
        <Verify />
        <Steps />
        <Faq />
        <ClosingCta />
      </main>
      <SiteFooter />
    </div>
  );
}

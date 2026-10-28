import { Link } from "react-router-dom";
import {
  Phone,
  Mail,
  MapPin,
  Clock,
  Headphones,
  Building,
  Globe2,
  CheckCircle2,
} from "lucide-react";

import {
  EYEBROW,
  HERO_HEADING,
  SECTION_HEADING,
  BODY_LARGE,
  BODY,
  TEXT,
  TEXT_MUTED,
  PRIMARY,
} from "@/components/landing/typography";

export default function ContactPage() {
  return (
    <div className="bg-[rgb(var(--color-bg))] text-[rgb(var(--color-text))] font-sans min-h-screen transition-colors duration-300">
      {/* Hero Section */}
      <section className="py-20 px-4 max-w-7xl mx-auto flex flex-col items-center text-center">
        <div
          className={`inline-flex items-center gap-1.5 bg-[rgb(var(--color-primary)/0.1)] px-3 py-1 rounded-md border border-[rgb(var(--color-primary)/0.2)] mb-6 ${EYEBROW} ${PRIMARY}`}
        >
          <Headphones className="w-4 h-4" /> Priority Support
        </div>

        <h1 className={`${HERO_HEADING} mb-6 ${TEXT}`}>
          Connect With <span className={PRIMARY}>Procare Nepal</span>
        </h1>

        <p className={`${BODY_LARGE} mb-10 max-w-2xl mx-auto ${TEXT_MUTED}`}>
          Whether you need urgent technical triage, subscription guidance, or
          want to deploy our system across your hospital network, our
          Kathmandu-based team is standing by.
        </p>

        <div className={`flex flex-wrap items-center justify-center gap-6 text-sm font-semibold ${TEXT_MUTED}`}>
          <div className="flex items-center gap-2">
            <Clock className={`w-4 h-4 ${PRIMARY}`} /> 9 AM - 6 PM (NPT)
          </div>
          <div className="flex items-center gap-2">
            <Globe2 className={`w-4 h-4 ${PRIMARY}`} /> 100% Local Resolution
          </div>
        </div>
      </section>

      {/* Primary Contact Methods */}
      <section className="py-12 px-4 max-w-7xl mx-auto">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {/* Phone */}
          <div className="bg-[rgb(var(--color-surface))] p-8 border border-[rgb(var(--color-border))] rounded-lg text-center hover:border-[rgb(var(--color-primary)/0.4)] transition-colors group">
            <div className="w-14 h-14 bg-[rgb(var(--color-bg))] border border-[rgb(var(--color-border))] rounded-full flex items-center justify-center mx-auto mb-6 group-hover:bg-[rgb(var(--color-primary)/0.08)] group-hover:border-[rgb(var(--color-primary)/0.15)] transition-colors">
              <Phone className={`w-6 h-6 ${PRIMARY}`} />
            </div>
            <h3 className={`text-xl font-semibold tracking-tight mb-2 ${TEXT}`}>
              Direct Phone
            </h3>
            <p className={`${BODY} mb-4 ${TEXT_MUTED}`}>
              Immediate triage for technical blockers or rapid deployment
              inquiries.
            </p>
            <a
              className={`text-2xl font-bold transition-colors hover:opacity-75 ${PRIMARY}`}
              href="tel:+9779860577865"
            >
              +977 986-0577865
            </a>
          </div>

          {/* Email */}
          <div className="bg-[rgb(var(--color-surface))] p-8 border border-[rgb(var(--color-border))] rounded-lg text-center hover:border-[rgb(var(--color-primary)/0.4)] transition-colors group">
            <div className="w-14 h-14 bg-[rgb(var(--color-bg))] border border-[rgb(var(--color-border))] rounded-full flex items-center justify-center mx-auto mb-6 group-hover:bg-[rgb(var(--color-primary)/0.08)] group-hover:border-[rgb(var(--color-primary)/0.15)] transition-colors">
              <Mail className={`w-6 h-6 ${PRIMARY}`} />
            </div>
            <h3 className={`text-xl font-semibold tracking-tight mb-2 ${TEXT}`}>
              Email Desk
            </h3>
            <p className={`${BODY} mb-4 ${TEXT_MUTED}`}>
              For detailed migration plans, custom feature requests, and
              official billing.
            </p>
            <a
              className={`text-lg font-bold transition-colors hover:opacity-75 ${PRIMARY}`}
              href="mailto:procarenepal@gmail.com"
            >
              procarenepal@gmail.com
            </a>
          </div>

          {/* Location */}
          <div className="bg-[rgb(var(--color-surface))] p-8 border border-[rgb(var(--color-border))] rounded-lg text-center hover:border-[rgb(var(--color-primary)/0.4)] transition-colors group">
            <div className="w-14 h-14 bg-[rgb(var(--color-bg))] border border-[rgb(var(--color-border))] rounded-full flex items-center justify-center mx-auto mb-6 group-hover:bg-[rgb(var(--color-primary)/0.08)] group-hover:border-[rgb(var(--color-primary)/0.15)] transition-colors">
              <MapPin className={`w-6 h-6 ${PRIMARY}`} />
            </div>
            <h3 className={`text-xl font-semibold tracking-tight mb-2 ${TEXT}`}>
              National HQ
            </h3>
            <p className={`${BODY} mb-4 ${TEXT_MUTED}`}>
              Schedule an in-person architectural review for large-scale clinic
              networks.
            </p>
            <p className={`text-lg font-bold ${TEXT}`}>
              Tripureshwor, Kathmandu
              <br />
              <span className={`text-base font-medium ${TEXT_MUTED}`}>
                Nepal
              </span>
            </p>
          </div>
        </div>
      </section>

      {/* Auxiliary Info */}
      <section className="py-24 border-y border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))]">
        <div className="max-w-4xl mx-auto px-4 grid grid-cols-1 md:grid-cols-2 gap-12 items-start">
          <div className="space-y-6">
            <h3 className={`text-2xl font-semibold tracking-tight mb-4 ${TEXT}`}>
              Need a Live Demonstration?
            </h3>
            <p className={`${BODY} ${TEXT_MUTED}`}>
              If you are evaluating Procare Software for a new medical facility
              or migrating from an older legacy system, we highly recommend
              booking a specialized 1-on-1 walk-through.
            </p>
            <Link
              className={`inline-flex items-center gap-2 bg-[rgb(var(--color-surface))] font-semibold px-6 py-3 rounded border border-[rgb(var(--color-primary)/0.3)] hover:bg-[rgb(var(--color-primary)/0.06)] transition-colors focus:outline-none ${PRIMARY}`}
              to="/demo"
            >
              <Building className="w-5 h-5" /> Initialize Demo Setup
            </Link>
          </div>

          <div className="border-t border-[rgb(var(--color-border))] pt-8 md:border-t-0 md:border-l md:pl-12 md:pt-0">
            <h3 className={`text-xl font-semibold tracking-tight mb-4 ${TEXT}`}>
              Emergency Support SLA
            </h3>
            <ul className="space-y-3">
              {[
                "Critical Server Outages: Immediate Escalation via Phone",
                "Prescription / Billing Blockers: < 2 Hour Resolution",
                "Standard Feature Training: Scheduled Next Business Day",
                "Data Migration Requests: Assigned Dedicated Engineer",
              ].map((item, idx) => (
                <li
                  key={idx}
                  className={`flex gap-3 text-sm font-medium leading-relaxed ${TEXT_MUTED}`}
                >
                  <CheckCircle2 className={`w-5 h-5 flex-shrink-0 mt-0.5 ${PRIMARY}`} />
                  {item}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      {/* Terminal CTA */}
      <section className="py-20 bg-[rgb(var(--color-primary))] px-4 text-center">
        <div className="max-w-4xl mx-auto">
          <h2 className={`${SECTION_HEADING} mb-6 text-white`}>
            Stop Fighting Your Medical Software
          </h2>
          <p className="text-lg mb-10 max-w-2xl mx-auto font-medium leading-relaxed text-white/85">
            Reach out to our domestic team today. We build tools that get out of
            the doctor's way, allowing your clinic to focus entirely on patient
            velocity.
          </p>

          <div className="flex flex-col sm:flex-row gap-4 justify-center">
            <a
              className={`bg-white font-bold px-8 py-4 text-sm uppercase tracking-wider hover:opacity-90 transition-opacity rounded border-2 border-transparent w-full sm:w-auto ${PRIMARY}`}
              href="tel:+9779860577865"
            >
              Call Headquarters
            </a>
            <a
              className="bg-white/10 text-white font-bold px-8 py-4 text-sm uppercase tracking-wider hover:bg-white/20 transition-colors rounded border-2 border-white/30 w-full sm:w-auto"
              href="mailto:procarenepal@gmail.com"
            >
              Draft Email Inquiry
            </a>
          </div>
        </div>
      </section>
    </div>
  );
}

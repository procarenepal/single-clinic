import {
  Clock,
  Video,
  ShieldCheck,
  ArrowRight,
  User, // Just a placeholder, actually use normal english Building2 below
  Mail,
  Phone,
  MessageSquare,
  CheckCircle2,
  Stethoscope,
  Computer,
  Building2 as HospitalIcon,
  FileQuestion,
} from "lucide-react";

import {
  EYEBROW,
  HERO_HEADING,
  SECTION_HEADING,
  CARD_HEADING,
  BODY_LARGE,
  BODY,
  TEXT,
  TEXT_MUTED,
  PRIMARY,
} from "@/components/landing/typography";

export default function DemoPage() {
  return (
    <div className="bg-[rgb(var(--color-bg))] text-[rgb(var(--color-text))] font-sans min-h-screen transition-colors duration-300">
      {/* Hero Section */}
      <section className="py-20 px-4 max-w-7xl mx-auto flex flex-col lg:flex-row items-center gap-16">
        <div className="w-full lg:w-1/2">
          <div
            className={`inline-flex items-center gap-1.5 bg-[rgb(var(--color-primary)/0.1)] px-3 py-1 rounded-md border border-[rgb(var(--color-primary)/0.2)] mb-6 ${EYEBROW} ${PRIMARY}`}
          >
            <Video className="w-4 h-4" /> 1-on-1 Guided Demo
          </div>
          <h1 className={`${HERO_HEADING} mb-6 ${TEXT}`}>
            See Your Clinic's Future <br />{" "}
            <span className={PRIMARY}>In Real-Time</span>
          </h1>
          <p className={`${BODY_LARGE} mb-8 max-w-xl ${TEXT_MUTED}`}>
            Schedule a personalized walkthrough with a Nepali healthcare systems
            architect. We'll show you exactly how Procare Software will
            eliminate your unique administrative bottlenecks and upgrade patient
            care.
          </p>

          <div className={`flex flex-wrap items-center gap-6 text-sm font-semibold ${TEXT_MUTED}`}>
            <div className="flex items-center gap-2">
              <Clock className={`w-4 h-4 ${PRIMARY}`} /> 30-45 Minute Session
            </div>
            <div className="flex items-center gap-2">
              <ShieldCheck className={`w-4 h-4 ${PRIMARY}`} /> Free & No
              Obligation
            </div>
          </div>
        </div>

        <div className="w-full lg:w-1/2 relative group">
          <div className="absolute inset-0 bg-[rgb(var(--color-primary)/0.1)] rounded-xl transform rotate-2 group-hover:rotate-3 transition-transform duration-500 border border-[rgb(var(--color-primary)/0.2)]" />
          <div className="p-2 bg-[rgb(var(--color-surface))] border border-[rgb(var(--color-border))] rounded-xl relative z-10 transition-transform duration-500 group-hover:-translate-y-1">
            <img
              alt="Healthcare software demo visualization"
              className="rounded-lg border border-[rgb(var(--color-border))] w-full h-auto object-cover aspect-[4/3]"
              src="/images/demo_booking_hero.png"
              onError={(e) => {
                (e.target as HTMLImageElement).src =
                  "https://images.unsplash.com/photo-1576091160550-2173ff9e5ee5?auto=format&fit=crop&w=1000&q=80";
              }}
            />
          </div>
        </div>
      </section>

      {/* Booking Form & Expectation Section */}
      <section className="py-24 border-y border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))]">
        <div className="max-w-7xl mx-auto px-4 grid grid-cols-1 lg:grid-cols-5 gap-12 lg:gap-16">
          {/* Main Booking Form */}
          <div className="lg:col-span-3">
            <div className="bg-[rgb(var(--color-bg))] border border-[rgb(var(--color-border))] rounded-lg p-6 md:p-10">
              <div className="mb-8">
                <h2 className={`text-2xl font-semibold tracking-tight mb-2 ${TEXT}`}>
                  Request Your Session
                </h2>
                <p className={`text-sm ${TEXT_MUTED}`}>
                  Fill in your details, and our local implementation team will
                  coordinate a time that suits your clinic's schedule.
                </p>
              </div>

              <form className="space-y-6">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  {/* Name Fields */}
                  <div className="space-y-1.5">
                    <label className={`text-sm font-semibold flex items-center gap-1.5 ${TEXT}`}>
                      <User className={`w-4 h-4 ${TEXT_MUTED}`} /> First Name{" "}
                      <span className="text-red-500">*</span>
                    </label>
                    <input
                      required
                      className="w-full h-11 px-3 bg-[rgb(var(--color-surface))] border border-[rgb(var(--color-border))] rounded text-sm text-[rgb(var(--color-text))] focus:outline-none focus:border-[rgb(var(--color-primary))] focus:ring-1 focus:ring-[rgb(var(--color-primary))] transition-colors"
                      placeholder="e.g. Ramesh"
                      type="text"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className={`text-sm font-semibold ${TEXT}`}>
                      Last Name <span className="text-red-500">*</span>
                    </label>
                    <input
                      required
                      className="w-full h-11 px-3 bg-[rgb(var(--color-surface))] border border-[rgb(var(--color-border))] rounded text-sm text-[rgb(var(--color-text))] focus:outline-none focus:border-[rgb(var(--color-primary))] focus:ring-1 focus:ring-[rgb(var(--color-primary))] transition-colors"
                      placeholder="e.g. Sharma"
                      type="text"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  {/* Contact Fields */}
                  <div className="space-y-1.5">
                    <label className={`text-sm font-semibold flex items-center gap-1.5 ${TEXT}`}>
                      <Mail className={`w-4 h-4 ${TEXT_MUTED}`} /> Email Address{" "}
                      <span className="text-red-500">*</span>
                    </label>
                    <input
                      required
                      className="w-full h-11 px-3 bg-[rgb(var(--color-surface))] border border-[rgb(var(--color-border))] rounded text-sm text-[rgb(var(--color-text))] focus:outline-none focus:border-[rgb(var(--color-primary))] focus:ring-1 focus:ring-[rgb(var(--color-primary))] transition-colors"
                      placeholder="ramesh@clinic.com.np"
                      type="email"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className={`text-sm font-semibold flex items-center gap-1.5 ${TEXT}`}>
                      <Phone className={`w-4 h-4 ${TEXT_MUTED}`} /> Phone Number{" "}
                      <span className="text-red-500">*</span>
                    </label>
                    <input
                      required
                      className="w-full h-11 px-3 bg-[rgb(var(--color-surface))] border border-[rgb(var(--color-border))] rounded text-sm text-[rgb(var(--color-text))] focus:outline-none focus:border-[rgb(var(--color-primary))] focus:ring-1 focus:ring-[rgb(var(--color-primary))] transition-colors"
                      placeholder="+977 98XXXXXXXX"
                      type="tel"
                    />
                  </div>
                </div>

                {/* Clinic Name */}
                <div className="space-y-1.5">
                  <label className={`text-sm font-semibold flex items-center gap-1.5 ${TEXT}`}>
                    <HospitalIcon className={`w-4 h-4 ${TEXT_MUTED}`} /> Clinic /
                    Hospital Name <span className="text-red-500">*</span>
                  </label>
                  <input
                    required
                    className="w-full h-11 px-3 bg-[rgb(var(--color-surface))] border border-[rgb(var(--color-border))] rounded text-sm text-[rgb(var(--color-text))] focus:outline-none focus:border-[rgb(var(--color-primary))] focus:ring-1 focus:ring-[rgb(var(--color-primary))] transition-colors"
                    placeholder="Enter official medical facility name"
                    type="text"
                  />
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  {/* Dropdowns */}
                  <div className="space-y-1.5">
                    <label className={`text-sm font-semibold ${TEXT}`}>
                      Your Professional Role{" "}
                      <span className="text-red-500">*</span>
                    </label>
                    <div className="relative">
                      <select
                        required
                        className="w-full h-11 pl-3 pr-10 bg-[rgb(var(--color-surface))] border border-[rgb(var(--color-border))] rounded text-sm text-[rgb(var(--color-text))] focus:outline-none focus:border-[rgb(var(--color-primary))] focus:ring-1 focus:ring-[rgb(var(--color-primary))] appearance-none transition-colors"
                      >
                        <option disabled selected value="">
                          Select your role...
                        </option>
                        <option value="doctor">
                          Medical Doctor / Physician
                        </option>
                        <option value="manager">
                          Practice / Clinic Manager
                        </option>
                        <option value="admin">Hospital Administrator</option>
                        <option value="owner">Clinic Owner / Director</option>
                        <option value="pharmacist">Pharmacist</option>
                        <option value="other">
                          Other Healthcare Professional
                        </option>
                      </select>
                      <div className="absolute inset-y-0 right-3 flex items-center pointer-events-none">
                        <svg
                          className={`w-4 h-4 ${TEXT_MUTED}`}
                          fill="none"
                          stroke="currentColor"
                          viewBox="0 0 24 24"
                        >
                          <path
                            d="M19 9l-7 7-7-7"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeWidth="2"
                          />
                        </svg>
                      </div>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label className={`text-sm font-semibold ${TEXT}`}>
                      Primary Software Interest{" "}
                      <span className="text-red-500">*</span>
                    </label>
                    <div className="relative">
                      <select
                        required
                        className="w-full h-11 pl-3 pr-10 bg-[rgb(var(--color-surface))] border border-[rgb(var(--color-border))] rounded text-sm text-[rgb(var(--color-text))] focus:outline-none focus:border-[rgb(var(--color-primary))] focus:ring-1 focus:ring-[rgb(var(--color-primary))] appearance-none transition-colors"
                      >
                        <option disabled selected value="">
                          Select main interest...
                        </option>
                        <option value="all">Complete System End-to-End</option>
                        <option value="emr">
                          Digital Patient Records (EMR/EHR)
                        </option>
                        <option value="appointments">
                          Smart Appointment Scheduling
                        </option>
                        <option value="pharmacy">
                          Pharmacy & Inventory Ledger
                        </option>
                        <option value="billing">
                          Automated Billing & Accounts
                        </option>
                        <option value="other">
                          Specific Integration Requirements
                        </option>
                      </select>
                      <div className="absolute inset-y-0 right-3 flex items-center pointer-events-none">
                        <svg
                          className={`w-4 h-4 ${TEXT_MUTED}`}
                          fill="none"
                          stroke="currentColor"
                          viewBox="0 0 24 24"
                        >
                          <path
                            d="M19 9l-7 7-7-7"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeWidth="2"
                          />
                        </svg>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Challenges Textarea */}
                <div className="space-y-1.5">
                  <label className={`text-sm font-semibold flex items-center gap-1.5 ${TEXT}`}>
                    <MessageSquare className={`w-4 h-4 ${TEXT_MUTED}`} /> Key
                    Bottlenecks / Challenges (Optional)
                  </label>
                  <textarea
                    className="w-full p-3 bg-[rgb(var(--color-surface))] border border-[rgb(var(--color-border))] rounded text-sm text-[rgb(var(--color-text))] focus:outline-none focus:border-[rgb(var(--color-primary))] focus:ring-1 focus:ring-[rgb(var(--color-primary))] transition-colors min-h-[100px] resize-y"
                    placeholder="Briefly describe what issues you are trying to solve (e.g. slow patient intake, untracked medicine expiry, complex commission splitting...)"
                  />
                </div>

                {/* Submit */}
                <div className="pt-4 border-t border-[rgb(var(--color-border))]">
                  <button
                    className="w-full sm:w-auto bg-[rgb(var(--color-primary))] hover:opacity-90 text-white font-bold h-12 px-10 rounded text-sm uppercase tracking-wider transition-opacity border-2 border-transparent focus:outline-none flex items-center justify-center gap-2 mx-auto sm:mx-0"
                    type="submit"
                  >
                    Finalize Demo Request
                    <ArrowRight className="w-4 h-4" />
                  </button>
                  <p className={`text-xs mt-4 text-center sm:text-left ${TEXT_MUTED}`}>
                    By submitting, you agree to Procare's diagnostic review
                    process. We guard your data fiercely under local privacy
                    guidelines.
                  </p>
                </div>
              </form>
            </div>
          </div>

          {/* Sidebar Info */}
          <div className="lg:col-span-2 space-y-6">
            {/* What to expect */}
            <div className="bg-[rgb(var(--color-surface))] border border-[rgb(var(--color-border))] rounded-lg p-6">
              <div className="flex items-center gap-3 border-b border-[rgb(var(--color-border))] pb-4 mb-5">
                <div className="w-10 h-10 bg-[rgb(var(--color-primary)/0.08)] border border-[rgb(var(--color-primary)/0.15)] rounded-md flex items-center justify-center">
                  <Video className={`w-5 h-5 ${PRIMARY}`} />
                </div>
                <h3 className={`${CARD_HEADING} text-lg ${TEXT}`}>
                  What To Expect
                </h3>
              </div>

              <ul className="space-y-4">
                {[
                  "Detailed requirements gathering call.",
                  "Personalized Nepal-specific workflow configuration showcase.",
                  "Q&A session with system deployment engineers.",
                  "Transparent hardware integration limits discussion.",
                  "Clear, straightforward cost analysis tailored to your size.",
                ].map((item, idx) => (
                  <li
                    key={idx}
                    className={`flex gap-3 text-sm font-medium leading-relaxed ${TEXT_MUTED}`}
                  >
                    <CheckCircle2 className="w-5 h-5 text-[rgb(var(--color-success))] flex-shrink-0 mt-0.5" />
                    {item}
                  </li>
                ))}
              </ul>
            </div>

            {/* Common FAQ */}
            <div className="bg-[rgb(var(--color-surface))] border border-[rgb(var(--color-border))] rounded-lg p-6">
              <div className="flex items-center gap-3 border-b border-[rgb(var(--color-border))] pb-4 mb-5">
                <div className="w-10 h-10 bg-[rgb(var(--color-primary)/0.08)] border border-[rgb(var(--color-primary)/0.15)] rounded-md flex items-center justify-center">
                  <FileQuestion className={`w-5 h-5 ${PRIMARY}`} />
                </div>
                <h3 className={`${CARD_HEADING} text-lg ${TEXT}`}>Quick FAQ</h3>
              </div>

              <div className="space-y-5 text-sm">
                <div>
                  <h4 className={`font-semibold mb-1 ${TEXT}`}>
                    Do I need technical knowledge?
                  </h4>
                  <p className={TEXT_MUTED}>
                    No. We demonstrate the system assuming standard computer
                    literacy. It's built to be intuitive.
                  </p>
                </div>
                <div>
                  <h4 className={`font-semibold mb-1 ${TEXT}`}>
                    Is this an automated recording?
                  </h4>
                  <p className={TEXT_MUTED}>
                    No. You speak directly with a live Nepalese software
                    engineer/specialist who will drive the screen for you.
                  </p>
                </div>
                <div>
                  <h4 className={`font-semibold mb-1 ${TEXT}`}>
                    Can I invite my staff?
                  </h4>
                  <p className={TEXT_MUTED}>
                    Absolutely. We encourage having doctors, receptionists, and
                    owners on the same demo evaluation call.
                  </p>
                </div>
              </div>
            </div>

            {/* Direct Contact Block */}
            <div className="bg-[rgb(var(--color-primary))] rounded-lg p-6 text-center">
              <h3 className="font-semibold text-white mb-2">
                Need Immediate Triage?
              </h3>
              <p className="text-white/70 text-sm mb-6">
                Skip the form and contact deployment specialists directly.
              </p>

              <div className="space-y-3 text-sm font-medium text-white/90">
                <div className="flex items-center justify-center gap-2">
                  <Phone className="w-4 h-4 text-white" /> +977 986-0577865
                </div>
                <div className="flex items-center justify-center gap-2">
                  <Mail className="w-4 h-4 text-white" />{" "}
                  procarenepal@gmail.com
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Trust Signals End */}
      <section className="py-24 bg-[rgb(var(--color-bg))] px-4">
        <div className="max-w-5xl mx-auto text-center">
          <h2 className={`${SECTION_HEADING} mb-6 ${TEXT}`}>
            Why Hundreds of Nepali Clinics Chose Us After Their Demo
          </h2>
          <p className={`${BODY_LARGE} mb-12 max-w-2xl mx-auto ${TEXT_MUTED}`}>
            Our platform isn't just theory. See precisely why local institutions
            abandon legacy systems and paper records immediately after a
            platform walk-through.
          </p>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 text-left">
            {[
              {
                title: "NMC Validated Data",
                description:
                  "Built-in checks for NMC licensing limits, native BS Dates, and government-standard reporting exports.",
                icon: <ShieldCheck className={`w-6 h-6 ${PRIMARY}`} />,
              },
              {
                title: "Zero Layout Confusion",
                description:
                  "Clean, flat UI prevents clerk fatigue. Navigation paths are aggressively optimized for one-click access.",
                icon: <Computer className={`w-6 h-6 ${PRIMARY}`} />,
              },
              {
                title: "Pharmacy Loop Closure",
                description:
                  "Prescriptions automatically decrement physical local pharmacy inventory logic. No double-entry required.",
                icon: <Stethoscope className={`w-6 h-6 ${PRIMARY}`} />,
              },
            ].map((feature, idx) => (
              <div
                key={idx}
                className="bg-[rgb(var(--color-surface))] p-6 border border-[rgb(var(--color-border))] rounded-md"
              >
                <div className="w-10 h-10 bg-[rgb(var(--color-primary)/0.08)] border border-[rgb(var(--color-primary)/0.15)] rounded flex items-center justify-center mb-4">
                  {feature.icon}
                </div>
                <h3 className={`${CARD_HEADING} text-lg mb-2 ${TEXT}`}>
                  {feature.title}
                </h3>
                <p className={`${BODY} ${TEXT_MUTED}`}>
                  {feature.description}
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}

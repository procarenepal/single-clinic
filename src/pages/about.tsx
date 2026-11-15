import React, { useState, useEffect } from "react";
import { Link } from "react-router-dom";
import {
  Activity,
  MonitorSmartphone,
  ShieldCheck,
  Sparkles,
} from "lucide-react";

import { clinicService } from "@/services/clinicService";
import { PUBLIC_HOMEPAGE_CLINIC_ID } from "@/services/landingPageService";
import { siteConfig } from "@/config/site";
import { Carousel } from "@/components/ui/Carousel";
import {
  EYEBROW,
  HERO_HEADING,
  SECTION_HEADING,
  CTA_HEADING,
  BODY_LARGE,
  TEXT,
  TEXT_MUTED,
  PRIMARY,
} from "@/components/landing/typography";

export default function AboutPage() {
  const [clinicName, setClinicName] = useState<string>(siteConfig.name);

  // Fetch clinic branding — from the PUBLIC profile mirror (readable with
  // no login at all). This used to only run once logged in, so an
  // anonymous visitor always saw the siteConfig placeholder, never the
  // clinic's real configured name.
  useEffect(() => {
    let cancelled = false;

    clinicService
      .getPublicClinicProfile(PUBLIC_HOMEPAGE_CLINIC_ID)
      .then((profile) => {
        if (cancelled || !profile?.name) return;
        setClinicName(profile.name);
      })
      .catch(() => {
        /* silently fall back */
      });

    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="bg-[rgb(var(--color-bg))] text-[rgb(var(--color-text))] min-h-screen selection:bg-[rgb(var(--color-primary)/0.2)]">
      {/* Hero Section - Split Layout */}
      <section className="relative pt-16 pb-24 lg:pt-24 lg:pb-32 px-4 overflow-hidden">
        {/* Subtle Background Tints */}
        <div className="absolute inset-0 z-0 pointer-events-none">
          <div className="absolute top-0 right-0 w-1/2 h-full bg-[rgb(var(--color-primary)/0.02)] rounded-bl-[100px]" />
        </div>

        <div className="relative z-10 max-w-7xl mx-auto px-4 flex flex-col lg:flex-row items-center gap-12 lg:gap-16">
          <div className="flex-1 text-center lg:text-left max-w-2xl">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-md bg-[rgb(var(--color-surface-2))] border border-[rgb(var(--color-border))] mb-6">
              <span className="flex h-1.5 w-1.5 rounded-full bg-[rgb(var(--color-primary))]" />
              <span className={`${EYEBROW} ${TEXT_MUTED}`}>
                Laser Hospital
              </span>
            </div>

            <h1 className={`${HERO_HEADING} mb-6 ${TEXT}`}>
              Empowering Your Glow at{" "}
              <span className={PRIMARY}>{clinicName}</span>
            </h1>

            <p className={`${BODY_LARGE} mb-10 max-w-xl mx-auto lg:mx-0 ${TEXT_MUTED}`}>
              Dermatology, laser, and aesthetic care in Itahari, Nepal,
              combining qualified clinical expertise with modern treatment
              technology.
            </p>
          </div>

          <div className="flex-1 w-full relative">
            <div className="relative bg-[rgb(var(--color-surface))] p-2 rounded-2xl border border-[rgb(var(--color-border))] shadow-[0_10px_40px_-10px_rgba(var(--color-primary)/0.15)] overflow-hidden">
              <div className="h-[350px] lg:h-[450px]">
                <Carousel
                  autoPlayInterval={5000}
                  items={[
                    <div key="c1" className="w-full h-full relative">
                      <img
                        alt="Clinic Interior"
                        className="w-full h-full object-cover rounded-xl"
                        src="https://images.unsplash.com/photo-1629909613654-28e377c37b09?ixlib=rb-4.0.3&auto=format&fit=crop&w=1200&q=80"
                      />
                      <div className="absolute inset-0 bg-gradient-to-t from-black/20 to-transparent pointer-events-none" />
                    </div>,
                    <div key="c2" className="w-full h-full relative">
                      <img
                        alt="Skincare Technology"
                        className="w-full h-full object-cover rounded-xl"
                        src="https://images.unsplash.com/photo-1576091160550-2173dba999ef?ixlib=rb-4.0.3&auto=format&fit=crop&w=1200&q=80"
                      />
                      <div className="absolute inset-0 bg-gradient-to-t from-black/20 to-transparent pointer-events-none" />
                    </div>,
                    <div key="c3" className="w-full h-full relative">
                      <img
                        alt="Clinical Procedure"
                        className="w-full h-full object-cover rounded-xl"
                        src="https://images.unsplash.com/photo-1598440947619-2c35fc9aa908?ixlib=rb-4.0.3&auto=format&fit=crop&w=1200&q=80"
                      />
                      <div className="absolute inset-0 bg-gradient-to-t from-black/20 to-transparent pointer-events-none" />
                    </div>,
                  ]}
                />
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Philosophy Section */}
      <section className="py-24 border-y border-[rgb(var(--color-border))] bg-[rgb(var(--color-surface))] relative">
        <div className="max-w-7xl mx-auto px-4 grid grid-cols-1 lg:grid-cols-2 gap-20 items-center">
          <div className="relative group order-2 lg:order-1">
            <div className="absolute -inset-4 bg-[rgb(var(--color-primary)/0.05)] rounded-2xl -rotate-2 scale-95 group-hover:rotate-0 group-hover:scale-100 transition-all duration-700" />
            <div className="relative aspect-[4/5] rounded-xl overflow-hidden shadow-2xl border border-[rgb(var(--color-border))]">
              <img
                alt="The Science of Glow"
                className="w-full h-full object-cover transition-transform duration-1000 group-hover:scale-105"
                src="https://images.unsplash.com/photo-1616391182219-e080b4d1043a?ixlib=rb-4.0.3&auto=format&fit=crop&w=1200&q=80"
              />
            </div>
          </div>

          <div className="max-w-xl order-1 lg:order-2">
            <div className="inline-block px-3 py-1 rounded-md bg-[rgb(var(--color-surface-2))] border border-[rgb(var(--color-border))] text-[10px] font-bold uppercase tracking-widest text-[rgb(var(--color-text-muted))] mb-6">
              Our Clinical Philosophy
            </div>
            <h2 className={`${SECTION_HEADING} mb-8 ${PRIMARY}`}>
              Our Clinical Approach
            </h2>
            <div className="space-y-6 text-base lg:text-lg text-[rgb(var(--color-text-muted))] leading-relaxed font-medium">
              <p>
                We believe healthy, confident skin starts with proper clinical
                care — a thorough consultation, an accurate diagnosis, and a
                treatment plan built around your skin's actual needs.
              </p>
              <p>
                From dermatology consultations to advanced laser therapies, every
                treatment is carried out by qualified clinical staff, with care
                taken to suit the local climate and environment.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Core Values */}
      <section className="py-24 px-4 bg-[rgb(var(--color-bg))]">
        <div className="max-w-7xl mx-auto">
          <div className="text-center mb-16">
            <h2 className={`${SECTION_HEADING} mb-6 ${PRIMARY}`}>
              Clinical Pillars
            </h2>
            <p className="text-base lg:text-lg text-[rgb(var(--color-text-muted))] font-medium max-w-2xl mx-auto">
              Four concrete values defining our patient care and clinical
              execution.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
            {[
              {
                title: "Clinical Precision",
                description:
                  "Evidence-based dermatology and aesthetic treatments, tailored to each patient's skin.",
                icon: (
                  <Sparkles className="w-6 h-6 text-[rgb(var(--color-primary))]" />
                ),
                image:
                  "https://images.unsplash.com/photo-1596461404969-9ae70f2830c1?ixlib=rb-4.0.3&auto=format&fit=crop&w=800&q=80",
              },
              {
                title: "Medical Authority",
                description:
                  "Procedures are carried out by NMC-registered doctors and qualified clinical staff.",
                icon: (
                  <ShieldCheck className="w-6 h-6 text-[rgb(var(--color-primary))]" />
                ),
                image:
                  "https://images.unsplash.com/photo-1576091160550-2173dba999ef?ixlib=rb-4.0.3&auto=format&fit=crop&w=800&q=80",
              },
              {
                title: "Local Care",
                description:
                  "Treatment protocols suited to the local climate and conditions of Itahari, Nepal.",
                icon: (
                  <Activity className="w-6 h-6 text-[rgb(var(--color-primary))]" />
                ),
                image:
                  "https://images.unsplash.com/photo-1464822759023-fed622ff2c3b?ixlib=rb-4.0.3&auto=format&fit=crop&w=800&q=80",
              },
              {
                title: "Personalized Care",
                description:
                  "Every patient receives a skin assessment before a treatment plan is put together.",
                icon: (
                  <MonitorSmartphone className="w-6 h-6 text-[rgb(var(--color-primary))]" />
                ),
                image:
                  "https://images.unsplash.com/photo-1516533075015-a3838414c3ca?ixlib=rb-4.0.3&auto=format&fit=crop&w=800&q=80",
              },
            ].map((approach, index) => (
              <div
                key={index}
                className="group relative flex gap-6 p-8 bg-[rgb(var(--color-surface))] border border-[rgb(var(--color-border))] rounded-2xl hover:shadow-xl hover:border-[rgb(var(--color-primary)/0.3)] transition-all duration-500 overflow-hidden"
              >
                {/* Background Image Accent */}
                <div className="absolute inset-0 z-0 opacity-10 group-hover:opacity-20 transition-opacity duration-700 pointer-events-none">
                  <img
                    alt=""
                    className="w-full h-full object-cover grayscale"
                    src={approach.image}
                  />
                </div>
                <div className="absolute inset-0 bg-gradient-to-br from-[rgb(var(--color-surface))] via-[rgb(var(--color-surface))/0.98] to-[rgb(var(--color-surface))/0.9] z-[1] pointer-events-none" />

                <div className="relative z-10 w-12 h-12 bg-white flex-shrink-0 border border-[rgb(var(--color-border))] rounded-xl flex items-center justify-center mb-4 group-hover:scale-110 group-hover:shadow-md transition-all duration-500">
                  {approach.icon}
                </div>
                <div className="relative z-10">
                  <h3 className={`font-semibold text-xl tracking-tight mb-3 ${PRIMARY}`}>
                    {approach.title}
                  </h3>
                  <p className="text-base text-[rgb(var(--color-text-muted))] font-medium leading-relaxed">
                    {approach.description}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Terminal CTA */}
      <section className="py-24 relative overflow-hidden bg-gradient-to-br from-[rgb(var(--color-bg))] via-[rgb(var(--color-bg))] to-[rgba(var(--color-primary),0.1)] border-t border-[rgba(var(--color-border))]">
        <div className="max-w-4xl mx-auto text-center relative z-10 px-4">
          <h2 className={`${CTA_HEADING} mb-6 ${TEXT}`}>
            Begin Your Glow Journey
          </h2>
          <p className="text-[rgb(var(--color-text-muted))] text-lg mb-12 font-medium leading-relaxed max-w-2xl mx-auto">
            Book a consultation and get a treatment plan tailored to your
            skin.
          </p>

          <div className="flex flex-col sm:flex-row gap-6 justify-center items-center">
            <Link
              className="bg-[rgb(var(--color-primary))] text-white font-bold px-12 py-5 text-xs uppercase tracking-widest hover:bg-white hover:text-[rgb(var(--color-text))] transition-all duration-500 rounded-xl shadow-lg"
              to="/book"
            >
              Book Appointment
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}

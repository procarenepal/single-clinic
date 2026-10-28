export type SiteConfig = typeof siteConfig;

export const siteConfig = {
  name: "HSC Laser Hospital",
  description:
    "Hair & Skin Care Laser Hospital — dermatology, laser hair reduction, and aesthetic treatments in Itahari, Nepal.",
  navItems: [
    {
      label: "Home",
      href: "/",
    },
    {
      label: "Features",
      href: "/features",
    },
    {
      label: "About",
      href: "/about",
    },
  ],
  navMenuItems: [
    {
      label: "Features",
      href: "/features",
    },
    {
      label: "About",
      href: "/about",
    },
    {
      label: "Demo",
      href: "/demo",
    },
    {
      label: "Login",
      href: "/login",
    },
  ],
  links: {
    demo: "/demo",
    login: "/login",
    support: "/support",
    contact: "/contact",
    phone: "+977 970-6127862",
    email: "hsclaserhospitals@gmail.com",
  },
};

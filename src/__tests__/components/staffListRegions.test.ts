import { summariseRegions, type StaffRegion } from "@/app/[locale]/(dashboard)/admin/_components/staff-report/listExtras";

const state = (name: string, parent: string): StaffRegion => ({ id: name, type: "state", name, parent });
const city = (name: string, parent: string): StaffRegion => ({ id: name, type: "city", name, parent });
const country = (name: string): StaffRegion => ({ id: name, type: "country", name, parent: "" });

describe("summariseRegions", () => {
  it("drops a state already named by one of its cities and keeps the country on the city", () => {
    expect(summariseRegions([state("Karnataka", "India"), city("Bengaluru", "Karnataka, India")])).toBe("Bengaluru, Karnataka, India");
  });

  it("keeps the short city label when its state is not listed", () => {
    expect(summariseRegions([city("Makkah", "Makkah Province, Saudi Arabia")])).toBe("Makkah, Makkah Province");
  });

  it("names a city-state once", () => {
    expect(summariseRegions([state("Delhi", "India"), city("Delhi", "Delhi, India")])).toBe("Delhi, India");
  });

  it("shows a whole country by name", () => {
    expect(summariseRegions([country("Qatar")])).toBe("Qatar");
  });

  it("shows two places and counts the rest after dropping covered states", () => {
    const regions = [state("Kerala", "India"), city("Kochi", "Kerala, India"), city("Delhi", "Delhi, India"), state("Goa", "India")];
    expect(summariseRegions(regions)).toBe("Kochi, Kerala, India · Delhi +1");
  });
});

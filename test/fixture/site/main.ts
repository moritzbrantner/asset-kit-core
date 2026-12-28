import { number, showcase } from "../../../src/stage/index.ts";
import { windmill } from "../windmill.ts";

void showcase({
  title: "Example",
  tagline: "The smallest kit that uses every part of the core.",
  repository: "https://github.com/moritzbrantner/asset-kit-core",
  theme: { accent: "#d9a441", ink: "#f1ece0", paper: "#22262a" },
  scenes: [{
    id: "windmill", title: "Windmill", text: "Change the number of blades, or scrub the time.", duration: 4, mood: "day", ground: "cobbles",
    controls: [{ key: "blades", label: "Blades", type: "range", min: 2, max: 8, step: 1, value: 4 }],
    build(_, values) {
      const { object, rotor, clips } = windmill(number(values, "blades"));
      return { object, clips, sample: (t) => { rotor.rotation.z = (t / 4) * Math.PI * 2; } };
    },
  }],
});

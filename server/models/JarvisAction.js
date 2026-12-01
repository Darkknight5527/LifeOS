// One JARVIS request that changed something: what it changed (for the
// "Undo" button) and a plain summary. Old ones are pruned after 30 days.
import mongoose from "mongoose";
import { owned } from "../utils/owned.js";

const JarvisActionSchema = new mongoose.Schema({
  text: { type: String, default: "" }, // what was asked
  changes: { type: [String], default: [] }, // plain summaries
  ops: { type: mongoose.Schema.Types.Mixed, default: [] }, // [{ model, id, before }] in order
  undone: { type: Boolean, default: false },
  createdAt: { type: Number, default: () => Date.now(), index: true },
});
JarvisActionSchema.plugin(owned);
export default mongoose.model("JarvisAction", JarvisActionSchema, "jarvis_actions");

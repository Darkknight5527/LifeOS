// Speech recognition for JARVIS (Android's own recogniser). Null when the
// native part isn't in this build.
import { requireOptionalNativeModule } from "expo-modules-core";

export default requireOptionalNativeModule("VoiceListen");

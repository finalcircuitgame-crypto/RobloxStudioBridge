# Studio plugin (starter)

The plugin is the Studio-side executor. It must only execute the allowlisted protocol operations and must validate every request again before acting.

The local-agent transport is the first development transport. A relay transport will be added as a separate adapter so that no public endpoint or shared secret needs to be embedded in the plugin.

For now this package contains the protocol contract only; the executable Luau plugin and Studio settings UI are the next implementation milestone. Do not install a placeholder as if it were a working plugin.

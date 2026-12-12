# Tree Beautifier

The document tree coloring feature from Neo+ extracted into a standalone plugin that works with any theme.

## Features

- **Colors by notebook group**: notebooks cycle through eight hues (45° apart) in tree order; documents follow their notebook.
- **Three layouts**:
  - Partition: tinted group + left color rail + spacing between groups;
  - Simple: only the notebook title, arrow and hover state are tinted;
  - Card: tinted group with rounded corners and an outline.
- **Three color styles**: Soft, Default, Vivid (chroma only).
- **Three initial-hue rules**:
  - Follow theme color (base hue from the theme accent);
  - Fixed initial hue (0–360°);
  - Always accent color (all groups share the accent).
- Colors are derived with `oklch(from …)`, so they follow theme color and light/dark changes automatically.
- The pinned-documents group always uses the first color.
- **Manual colors (extra)**: right-click a notebook or document → Plugins → Document tree color to pick one of nine presets or a custom color. Manual colors are inherited by sub-documents; a color set on a sub-document wins; **Follow notebook color** clears it.

## Usage

1. Enable the plugin; the tree is colored by notebook group immediately.
2. Settings → Marketplace → Downloaded → Plugins → Tree Beautifier to change layout, color style and initial hue.
3. Right-click any document or notebook and open **Plugins → Document tree color** to assign a color.
4. The command **Toggle colors** turns the feature off and on.

## Data

- Settings live in `data/storage/petal/siyuan-tree-beautifier/config.json` and sync with the workspace.
- The plugin only reads notebook/document IDs from the tree DOM; it does not modify content or block attributes.

## Limitations

- Colors are assigned by notebook order of appearance; with the virtualized tree, notebooks that appear later are appended to the sequence and stay stable for the session.
- Mobile frontends are not declared.
- Disabled in publish service (`disabledInPublish`).

## Origin and license

- The design, layouts and color parameters are extracted from the `appearance/coloredfolders` feature of [Neo-Plus](https://github.com/QYLexpired/Neo-Plus) (GPL-3.0).
- This project is distributed under GPL-3.0 as well; see `LICENSE`.
- Unlike the original, this plugin targets the flat virtualized tree of SiYuan 3.9 and does not depend on the Neo theme.

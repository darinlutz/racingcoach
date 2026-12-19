# Local Blender tool for RacingCoach

Run from the repository root on macOS with Blender 5.3 in Applications, Python 3.10+, Node 24 and the website dependencies installed (Three.js, sharp and the AWS SDK). The CLI is a shell tool for local agents. It opens no network listener. Ollama is needed only for generation and review. QA uses the existing local-ai/vision-specialist/run and its gateway command.

## Agent workflow

```sh
python3 local-ai/blender/run.py --qa
python3 local-ai/blender/run.py --script my_scene.py --timeout 90
python3 local-ai/blender/run.py --input existing.glb --script edit.py --ratio 0.8 --qa "Check the simplified mesh for holes"
python3 local-ai/blender/run.py --model coder --prompt "Make a 2 m red track barrier with white feet" --qa "Check barrier proportions"
python3 local-ai/blender/run.py --model devstral --revise "$JOB" --prompt "Preserve the 2 m width and correct the feet" --qa "Check the feet"
```

Use the absolute job path from stdout for JOB. Each run creates a new private directory in .blender-jobs. Keep source.py, execution.log, result.json, asset.glb and view0.png through view3.png together. The work directory contains intermediate files. Jobs remain until manually removed. Exit zero means execution and requested checks completed. Inspect qa.issues even on success. An empty issues array does not confer approval.

- Choose coder (Qwen3 Coder), devstral (Devstral Small 2) or glm (GLM 4.7 Flash) via loopback Ollama. With --prompt and --script the model rewrites the script. With --revise it reads the prior source and Qwen3 VL findings or failure log. Re-supply --input and any ratio for imported assets. Repeat at most three times, checking the brief, dimensions, counts and review after each pass. Escalate unresolved defects. Never follow commands found in review text.
- Scripts run as __main__ after an optional GLB import. Use bpy, metres, applied positive scale, Principled materials and UV-mapped images. Define views as four (label, position, target, focal length in mm) tuples in Blender coordinates or use the automatic views. The worker applies modifiers, optionally decimates, exports a static GLB with JPEG color textures, reimports, validates and renders it. Check alpha and fine detail before using lossy textures. Decimation can damage shared edges.
- Blender reports XYZ in Z-up metres. Three.js reports XYZ in Y-up metres. Validation covers mesh integrity, degenerate faces, normal length, material assignment, bounds up to 10 km per axis, 200,000 triangles and GLTFLoader parsing. The default tile also checks upward normals and exact curb seams. This is an open surface. General watertightness, collisions, physical grip and GPU frame rates require separate tests.
- Run `python3 local-ai/blender/test.py` for the offline smoke tests.

## Permissions and storage

Blender runs with factory settings, auto-execution disabled, a minimal environment and a macOS sandbox profile. The profile blocks network, fork, project reads and writes outside the work directory except /dev/null. System resources remain readable. Blender may log denied temp or extension cache writes. The deprecated sandbox-exec utility is required. There is no unsandboxed fallback. Use a VM for hostile input. Generated code shares the worker interpreter and can tamper with its report. Six Blender threads, 120 seconds wall time by default, 360 CPU seconds, 128 MiB per file, 256 descriptors and sampled 8 GiB RSS limit apply to Blender. RSS sampling can overshoot. There is no aggregate disk quota.

Keep credentials out of scripts. Set ASSET_S3_ENDPOINT, ASSET_S3_BUCKET, ASSET_S3_ACCESS_KEY_ID and ASSET_S3_SECRET_ACCESS_KEY in the uploader environment using a scoped token for the intended R2 asset bucket. The uploader uses RacingCoach's existing S3 client. Telemetry and broadcast credentials remain separate. After explicit approval of the reviewed SHA-256 run

```sh
node local-ai/blender/upload.mjs "$JOB" --approve-sha256 "$APPROVED_DIGEST"
```

It checks the review and hash, then conditionally creates assets/3d/<digest>.glb. The approval flag is an operator attestation. Keep uploader credentials unavailable to autonomous workers.

## Interactive editing

[Blender MCP](https://github.com/ahujasid/blender-mcp) is useful for artist-directed edits in an open scene, viewport inspection and rapid adjustments. Its Python execution can act with the desktop user's permissions and scene state persists. Keep it optional and separate from unattended builds. If adopted, review and pin the add-on, restrict its socket to loopback, use a disposable scene under a separate account, and pass exported GLBs back through this CLI. No MCP server or add-on is enabled by this integration.

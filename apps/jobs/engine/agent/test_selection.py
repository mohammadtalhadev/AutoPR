from pathlib import Path


def find_related_tests(changed_paths, workspace_root):
    root = Path(workspace_root)
    found = set()
    for rel in changed_paths:
        rel_path = Path(rel)
        stem = rel_path.stem
        suffix = rel_path.suffix
        parent = rel_path.parent
        name = rel_path.name
        if (
            ".test." in name
            or ".spec." in name
            or name.startswith("test_")
            or name.endswith(("_test.py", "_test.go"))
        ):
            if (root / rel_path).is_file():
                found.add(rel_path.as_posix())
            continue
        candidates = [
            parent / f"{stem}.test{suffix}",
            parent / f"{stem}.spec{suffix}",
            Path("__tests__") / parent / f"{stem}.test{suffix}",
        ]
        if suffix == ".py":
            candidates.append(parent / f"test_{stem}.py")
            candidates.append(parent / f"{stem}_test.py")
            candidates.append(Path("tests") / parent / f"test_{stem}.py")
        for candidate in candidates:
            if (root / candidate).is_file():
                found.add(candidate.as_posix())
    return sorted(found)

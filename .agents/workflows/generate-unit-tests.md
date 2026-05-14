---
description: Unit Test Generation Workflow
---
Trigger: When the user invokes this workflow. Instructions:

Analyze all Python files in the current active context.

For every file (e.g., utils.py), create a corresponding test file (e.g., test_utils.py).

Use the pytest framework.

Ensure every function has at least one positive test case and one edge case.

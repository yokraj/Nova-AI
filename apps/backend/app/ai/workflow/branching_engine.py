"""Branching Engine managing dynamic conditional execution paths.
"""

import ast
import operator
from typing import Any, Callable, Dict


_BINARY_OPS: Dict[type, Callable[[Any, Any], Any]] = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
    ast.FloorDiv: operator.floordiv,
    ast.Mod: operator.mod,
}

_UNARY_OPS: Dict[type, Callable[[Any], Any]] = {
    ast.Not: operator.not_,
    ast.UAdd: operator.pos,
    ast.USub: operator.neg,
}

_COMPARE_OPS: Dict[type, Callable[[Any, Any], bool]] = {
    ast.Eq: operator.eq,
    ast.NotEq: operator.ne,
    ast.Lt: operator.lt,
    ast.LtE: operator.le,
    ast.Gt: operator.gt,
    ast.GtE: operator.ge,
    ast.In: lambda a, b: a in b,
    ast.NotIn: lambda a, b: a not in b,
    ast.Is: operator.is_,
    ast.IsNot: operator.is_not,
}

_MAX_EXPR_LENGTH = 512
_MAX_AST_NODES = 64


class BranchingEngine:
    """Evaluates logic conditions via a restricted AST parser, selecting target branching routes."""

    def _eval_node(self, node: ast.AST, context_vars: Dict[str, Any]) -> Any:
        if isinstance(node, ast.Expression):
            return self._eval_node(node.body, context_vars)

        if isinstance(node, ast.Constant):
            if isinstance(node.value, (bool, int, float, str, type(None))):
                return node.value
            raise ValueError(f"Unsupported constant type: {type(node.value).__name__}")

        if isinstance(node, ast.Name):
            if not isinstance(node.ctx, ast.Load):
                raise ValueError("Only variable reads are permitted.")
            if node.id.startswith("_"):
                raise ValueError(f"Protected identifier '{node.id}' is not allowed.")
            if node.id not in context_vars:
                raise KeyError(f"Unknown context variable '{node.id}'.")
            return context_vars[node.id]

        if isinstance(node, ast.List):
            return [self._eval_node(elt, context_vars) for elt in node.elts]

        if isinstance(node, ast.Tuple):
            return tuple(self._eval_node(elt, context_vars) for elt in node.elts)

        if isinstance(node, ast.UnaryOp):
            op_fn = _UNARY_OPS.get(type(node.op))
            if op_fn is None:
                raise ValueError(f"Unsupported unary operator: {type(node.op).__name__}")
            return op_fn(self._eval_node(node.operand, context_vars))

        if isinstance(node, ast.BinOp):
            op_fn = _BINARY_OPS.get(type(node.op))
            if op_fn is None:
                raise ValueError(f"Unsupported binary operator: {type(node.op).__name__}")
            return op_fn(
                self._eval_node(node.left, context_vars),
                self._eval_node(node.right, context_vars),
            )

        if isinstance(node, ast.BoolOp):
            if isinstance(node.op, ast.And):
                result = True
                for val_node in node.values:
                    result = self._eval_node(val_node, context_vars)
                    if not result:
                        return result
                return result
            if isinstance(node.op, ast.Or):
                result = False
                for val_node in node.values:
                    result = self._eval_node(val_node, context_vars)
                    if result:
                        return result
                return result
            raise ValueError(f"Unsupported boolean operator: {type(node.op).__name__}")

        if isinstance(node, ast.Compare):
            left = self._eval_node(node.left, context_vars)
            for op, comparator in zip(node.ops, node.comparators):
                op_fn = _COMPARE_OPS.get(type(op))
                if op_fn is None:
                    raise ValueError(f"Unsupported comparison operator: {type(op).__name__}")
                right = self._eval_node(comparator, context_vars)
                if not op_fn(left, right):
                    return False
                left = right
            return True

        raise ValueError(f"Disallowed expression construct: {type(node).__name__}")

    def select_branch(self, condition_expr: str, context_vars: Dict[str, Any]) -> str:
        """Parses logical conditions safely using a restricted AST evaluator."""
        if not isinstance(condition_expr, str) or not condition_expr.strip():
            return "branch_default"
        if len(condition_expr) > _MAX_EXPR_LENGTH:
            return "branch_default"

        safe_vars = context_vars if isinstance(context_vars, dict) else {}
        try:
            tree = ast.parse(condition_expr, mode="eval")
            if sum(1 for _ in ast.walk(tree)) > _MAX_AST_NODES:
                return "branch_default"
            result = self._eval_node(tree, safe_vars)
            return "branch_true" if bool(result) else "branch_false"
        except Exception:
            return "branch_default"

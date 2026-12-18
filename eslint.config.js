import eslint from '@eslint/js'
import tseslint from 'typescript-eslint'

/**
 * Lightweight zero-dependency Rules-of-Hooks check for Preact components and custom hooks (#74).
 * Flags hook calls (`use[A-Z]...`) inside conditionals, loops, nested callbacks, or after
 * conditional/unconditional return statements inside the same component or hook body.
 */
const preactHooksPlugin = {
  rules: {
    'rules-of-hooks': {
      meta: {
        type: 'problem',
        docs: { description: 'Enforce Rules of Hooks for Preact components and custom hooks' },
        schema: []
      },
      create(context) {
        const isHookName = (name) => typeof name === 'string' && /^use[A-Z0-9]/.test(name)
        const isComponentName = (name) => typeof name === 'string' && /^[A-Z]/.test(name)

        function resolveFunctionName(node) {
          if (node.id && node.id.name) return node.id.name
          const parent = node.parent
          if (!parent) return null
          if (parent.type === 'VariableDeclarator' && parent.id && parent.id.type === 'Identifier') {
            return parent.id.name
          }
          if (
            parent.type === 'CallExpression' &&
            parent.parent &&
            parent.parent.type === 'VariableDeclarator' &&
            parent.parent.id &&
            parent.parent.id.type === 'Identifier'
          ) {
            return parent.parent.id.name
          }
          return null
        }

        const stack = []
        const CONDITIONAL_OR_LOOP = new Set([
          'IfStatement',
          'ConditionalExpression',
          'SwitchStatement',
          'LogicalExpression',
          'ForStatement',
          'ForInStatement',
          'ForOfStatement',
          'WhileStatement',
          'DoWhileStatement',
          'TryStatement'
        ])

        function isAnonymousDefaultExportComponent(node) {
          const parent = node.parent
          if (!parent) return false
          if (parent.type === 'ExportDefaultDeclaration') return true
          if (
            parent.type === 'CallExpression' &&
            parent.parent &&
            parent.parent.type === 'ExportDefaultDeclaration'
          ) {
            return true
          }
          return false
        }

        function enterFunction(node) {
          const name = resolveFunctionName(node)
          const parentScope = stack.length > 0 ? stack[stack.length - 1] : null
          const isNamedHookOrComponent = Boolean(name && (isHookName(name) || isComponentName(name)))
          const isAnonDefaultExport = !name && isAnonymousDefaultExportComponent(node)
          const isHookOrComponent = (isNamedHookOrComponent || isAnonDefaultExport) && !parentScope
          stack.push({
            node,
            isHookOrComponent,
            hasReturned: false,
            branchDepth: 0
          })
        }

        function exitFunction() {
          stack.pop()
        }

        function currentScope() {
          return stack.length > 0 ? stack[stack.length - 1] : null
        }

        function onBranchEnter() {
          const scope = currentScope()
          if (scope) scope.branchDepth += 1
        }

        function onBranchExit() {
          const scope = currentScope()
          if (scope) scope.branchDepth = Math.max(0, scope.branchDepth - 1)
        }

        const listeners = {
          FunctionDeclaration: enterFunction,
          'FunctionDeclaration:exit': exitFunction,
          FunctionExpression: enterFunction,
          'FunctionExpression:exit': exitFunction,
          ArrowFunctionExpression: enterFunction,
          'ArrowFunctionExpression:exit': exitFunction,
          ReturnStatement() {
            const scope = currentScope()
            if (scope && scope.isHookOrComponent) {
              scope.hasReturned = true
            }
          },
          CallExpression(node) {
            let calleeName = null
            if (node.callee.type === 'Identifier') {
              calleeName = node.callee.name
            } else if (
              node.callee.type === 'MemberExpression' &&
              !node.callee.computed &&
              node.callee.property.type === 'Identifier' &&
              node.callee.object.type === 'Identifier' &&
              (node.callee.object.name === 'hooks' || node.callee.object.name === 'React')
            ) {
              calleeName = node.callee.property.name
            }
            if (!isHookName(calleeName)) return

            const scope = currentScope()
            if (!scope) return
            if (!scope.isHookOrComponent) {
              // Inside a nested callback inside a component/hook -> invalid hook call
              if (stack.some(s => s.isHookOrComponent)) {
                context.report({
                  node,
                  message: `Preact hook "${calleeName}" cannot be called inside a nested callback or helper function.`
                })
              }
              return
            }
            if (scope.branchDepth > 0) {
              context.report({
                node,
                message: `Preact hook "${calleeName}" cannot be called conditionally or inside a loop.`
              })
              return
            }
            if (scope.hasReturned) {
              context.report({
                node,
                message: `Preact hook "${calleeName}" is called after an early return statement.`
              })
            }
          }
        }

        for (const type of CONDITIONAL_OR_LOOP) {
          listeners[type] = onBranchEnter
          listeners[`${type}:exit`] = onBranchExit
        }

        return listeners
      }
    }
  }
}

export default tseslint.config(
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.{ts,tsx}'],
    plugins: {
      'preact-hooks': preactHooksPlugin,
    },
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      '@typescript-eslint/no-explicit-any': 'warn',
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-case-declarations': 'off',
      'preact-hooks/rules-of-hooks': 'error',
    },
  },
  {
    ignores: ['dist/', 'node_modules/', '*.config.*'],
  }
)

import { ErrorCodes, errorBody } from "@forge/contracts";

/**
 * @param {import("fastify").FastifyInstance} app
 * @param {string} prefix
 * @param {{
 *   userStore: Awaited<ReturnType<typeof import("../services/user-store-file.js")["createUserStore"]>>,
 *   signToken: (user: { id: string, role?: string }) => string,
 *   auditLog?: { log: (r: Record<string, unknown>) => void },
 * }} opts
 */
export async function registerAuth(app, prefix, opts) {
  const { userStore, signToken, auditLog } = opts;

  app.post(
    `${prefix}/auth/register`,
    {
      schema: {
        body: {
          type: "object",
          required: ["email", "password"],
          properties: {
            email: { type: "string" },
            password: { type: "string", minLength: 6 },
            displayName: { type: "string" },
          },
        },
      },
    },
    async (request, reply) => {
      /** @type {{ email: string, password: string, displayName?: string }} */
      const body = /** @type {*} */ (request.body);
      try {
        const user = await userStore.createUser({
          email: body.email,
          password: body.password,
          displayName: body.displayName ?? "",
        });
        auditLog?.log({ action: "auth.register", userId: user.id });
        const token = signToken(user);
        reply.code(201);
        return { token, user };
      } catch (e) {
        const err = /** @type {{ code?: string, message?: string }} */ (e);
        if (err.code === "VALIDATION_ERROR") {
          return reply.code(400).send(
            errorBody({
              code: ErrorCodes.VALIDATION_ERROR,
              message: err.message || "validation failed",
            }),
          );
        }
        if (err.code === "CONFLICT") {
          return reply.code(409).send(
            errorBody({
              code: ErrorCodes.CONFLICT,
              message: err.message || "conflict",
            }),
          );
        }
        throw e;
      }
    },
  );

  app.post(
    `${prefix}/auth/login`,
    {
      schema: {
        body: {
          type: "object",
          required: ["email", "password"],
          properties: {
            email: { type: "string" },
            password: { type: "string" },
          },
        },
      },
    },
    async (request, reply) => {
      /** @type {{ email: string, password: string }} */
      const body = /** @type {*} */ (request.body);
      const user = await userStore.validateLogin(body.email, body.password);
      if (!user) {
        return reply.code(401).send(
          errorBody({
            code: ErrorCodes.UNAUTHORIZED,
            message: "invalid email or password",
          }),
        );
      }
      auditLog?.log({ action: "auth.login", userId: user.id });
      const token = signToken(user);
      return { token, user };
    },
  );

  app.get(
    `${prefix}/auth/me`,
    {
      preHandler: [app.authenticate],
    },
    async (request, reply) => {
      const sub = /** @type {{ sub: string }} */ (request.user);
      const user = await userStore.getById(sub.sub);
      if (!user) {
        return reply.code(401).send(
          errorBody({
            code: ErrorCodes.UNAUTHORIZED,
            message: "user no longer exists",
          }),
        );
      }
      return { user };
    },
  );
}

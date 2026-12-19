export class SpaceNotFoundError extends Error {
  readonly code = "SPACE_NOT_FOUND";
  readonly status = 404;

  constructor() {
    super("Пространство не найдено");
  }
}

export class SpaceWriteForbiddenError extends Error {
  readonly code = "SPACE_WRITE_FORBIDDEN";
  readonly status = 403;

  constructor() {
    super("Недостаточно прав для изменения пространства");
  }
}

export class SpaceNameConflictError extends Error {
  readonly code = "SPACE_NAME_CONFLICT";
  readonly status = 409;

  constructor() {
    super("Пространство с таким названием уже существует");
  }
}

export class DefaultSpaceDeleteError extends Error {
  readonly code = "DEFAULT_SPACE_DELETE_FORBIDDEN";
  readonly status = 409;

  constructor(message = "Исходное личное пространство нельзя удалить") {
    super(message);
  }
}

export class SpaceNotEmptyError extends Error {
  readonly code = "SPACE_NOT_EMPTY";
  readonly status = 409;

  constructor(message = "Сначала удалите или переместите содержимое пространства") {
    super(message);
  }
}

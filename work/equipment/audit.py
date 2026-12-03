def update(history, before, after, actor, at):
    if not after:
        raise ValueError('device name required')
    history.append((before, after, actor, at))

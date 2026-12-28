"""Tags: the household's labels for transactions."""
from fastapi import APIRouter, Depends, status
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.models.tag import Tag
from app.schemas.tag import TagCreate, TagResponse, TagUpdate
from app.services import tags

router = APIRouter(prefix="/tags", tags=["Tags"])


def _response(tag: Tag, count: int) -> TagResponse:
    return TagResponse(id=tag.id, name=tag.name, color=tag.color, transaction_count=count)


@router.get("", response_model=list[TagResponse])
def list_tags(db: Session = Depends(get_db)):
    counts = tags.transaction_counts(db)
    return [_response(tag, counts.get(tag.id, 0)) for tag in tags.list_tags(db)]


@router.post("", response_model=TagResponse, status_code=status.HTTP_201_CREATED)
def create_tag(tag_in: TagCreate, db: Session = Depends(get_db)):
    return _response(tags.create_tag(db, tag_in.name, tag_in.color), 0)


@router.put("/{tag_id}", response_model=TagResponse)
def update_tag(tag_id: str, tag_in: TagUpdate, db: Session = Depends(get_db)):
    tag = tags.update_tag(db, tag_id, tag_in.model_dump(exclude_unset=True))
    return _response(tag, tags.transaction_counts(db, tag.id).get(tag.id, 0))


@router.delete("/{tag_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_tag(tag_id: str, db: Session = Depends(get_db)):
    tags.delete_tag(db, tag_id)
    return None
